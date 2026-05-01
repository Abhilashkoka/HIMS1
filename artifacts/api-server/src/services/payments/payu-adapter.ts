/**
 * PayU (India) adapter — talks to PayU's classic merchant flow.
 *
 * References:
 *   https://devguide.payu.in/payu-hosted-checkout/integration-steps/
 *   https://devguide.payu.in/payu-hosted-checkout/server-side-integration/checksum-logic-for-hosted-checkout/
 *   https://devguide.payu.in/payu-hosted-checkout/server-side-integration/webhooks-and-server-to-server-notifications/
 *   https://devguide.payu.in/api-reference/merchant-api/refunds/
 *
 * PayU's flow is *not* a "create order, return id" REST call like Stripe or
 * Razorpay — instead the merchant computes a SHA-512 checksum locally and
 * the browser POSTs an HTML form to PayU's `/_payment` endpoint. So
 * `createOrder` here makes no network call: it generates the txnid, hash,
 * and the full set of form fields, and returns them via `extra` for the
 * frontend to render as a `<form action="…/_payment" method="post">`.
 *
 * Money convention:
 *   PayU's checksum and webhook fields use **rupees as decimal strings**
 *   (e.g. "499.00"), NOT paise. Internally we still carry integer minor
 *   units; this adapter converts at the boundary in `formatRupees`.
 *
 * Webhook signature:
 *   PayU posts the same form-encoded fields to the merchant's webhook URL.
 *   Verification recomputes a *reverse-order* SHA-512 hash:
 *     sha512(salt|status||||||udf5|udf4|udf3|udf2|udf1|email|firstname|productinfo|amount|txnid|key)
 *   and timing-safe compares it to the `hash` field in the body.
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

const PAYU_CHECKOUT_TEST = "https://test.payu.in/_payment";
const PAYU_CHECKOUT_LIVE = "https://secure.payu.in/_payment";
const PAYU_INFO_TEST = "https://test.payu.in/merchant/postservice.php?form=2";
const PAYU_INFO_LIVE = "https://info.payu.in/merchant/postservice.php?form=2";

function checkoutBase(creds: GatewayCredentials): string {
  return creds.mode === "live" ? PAYU_CHECKOUT_LIVE : PAYU_CHECKOUT_TEST;
}

function infoBase(creds: GatewayCredentials): string {
  return creds.mode === "live" ? PAYU_INFO_LIVE : PAYU_INFO_TEST;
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

/**
 * Convert integer paise → rupees as a fixed-2 decimal string, the format
 * PayU expects in its checksum input and form fields. We avoid floating
 * point by doing integer division on the minor units.
 */
function formatRupees(paise: number): string {
  const major = Math.trunc(paise / 100);
  const minor = paise % 100;
  return `${major}.${minor.toString().padStart(2, "0")}`;
}

function sha512Hex(input: string): string {
  return crypto.createHash("sha512").update(input, "utf8").digest("hex");
}

function timingSafeStringEq(a: string, b: string): boolean {
  // PayU sends hex strings; both should be lowercase but we normalise to
  // make the comparison resilient to case-only diffs (no security cost,
  // since the alphabet is hex).
  const aBuf = Buffer.from(a.toLowerCase(), "utf8");
  const bBuf = Buffer.from(b.toLowerCase(), "utf8");
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

interface PayUFormFields {
  key: string;
  txnid: string;
  amount: string;       // rupees as decimal string
  productinfo: string;
  firstname: string;
  email: string;
  phone: string;
  udf1: string;
  udf2: string;
  udf3: string;
  udf4: string;
  udf5: string;
  hash: string;
}

/**
 * Compute the order-creation checksum.
 * Format (forward): sha512(key|txnid|amount|productinfo|firstname|email|udf1|udf2|udf3|udf4|udf5||||||SALT)
 *                                                                                                        ^^^^^^ five empty udf6-10 separators
 */
function buildCreateHash(args: {
  key: string;
  txnid: string;
  amount: string;
  productinfo: string;
  firstname: string;
  email: string;
  udf1: string;
  udf2: string;
  udf3: string;
  udf4: string;
  udf5: string;
  salt: string;
}): string {
  // Five empty separators between udf5 and salt are the udf6-10 placeholders
  // PayU reserved but never shipped — they're still required in the hash.
  const concat =
    `${args.key}|${args.txnid}|${args.amount}|${args.productinfo}|` +
    `${args.firstname}|${args.email}|${args.udf1}|${args.udf2}|${args.udf3}|${args.udf4}|${args.udf5}` +
    `||||||${args.salt}`;
  return sha512Hex(concat);
}

/**
 * Compute the response/webhook checksum (PayU sends this back as `hash`).
 * Format (reverse): sha512(salt|status||||||udf5|udf4|udf3|udf2|udf1|email|firstname|productinfo|amount|txnid|key)
 *
 * If `additionalCharges` is present in the response, PayU prepends it to
 * the input before salt: sha512(additionalCharges|salt|status||||||...).
 * We honour that branch when the field is non-empty.
 *
 * Per PayU docs, the `email` and `firstname` fields used for the response
 * hash are taken **as posted in the request** (not as PayU might have
 * normalised them); the response payload echoes them back unchanged in
 * the same form fields, so we just read them straight off the body.
 */
function buildResponseHash(args: {
  salt: string;
  status: string;
  udf1: string;
  udf2: string;
  udf3: string;
  udf4: string;
  udf5: string;
  email: string;
  firstname: string;
  productinfo: string;
  amount: string;
  txnid: string;
  key: string;
  additionalCharges?: string;
}): string {
  const core =
    `${args.salt}|${args.status}||||||${args.udf5}|${args.udf4}|${args.udf3}|${args.udf2}|${args.udf1}|` +
    `${args.email}|${args.firstname}|${args.productinfo}|${args.amount}|${args.txnid}|${args.key}`;
  const input = args.additionalCharges ? `${args.additionalCharges}|${core}` : core;
  return sha512Hex(input);
}

/**
 * Map PayU `status` values to our internal event vocabulary.
 *   success         → payment.captured   (PayU auto-captures by default)
 *   failure         → payment.failed
 *   userCancelled   → payment.failed     (treat as terminal failure)
 *   pending         → payment.authorized (rare, e.g. netbanking late-confirm)
 */
function mapPayuStatus(status: string): { eventType: string; status: string } {
  const s = status.toLowerCase();
  if (s === "success") return { eventType: "payment.captured", status: "succeeded" };
  if (s === "failure" || s === "failed") return { eventType: "payment.failed", status: "failed" };
  if (s === "usercancelled") return { eventType: "payment.failed", status: "cancelled" };
  if (s === "pending") return { eventType: "payment.authorized", status: "processing" };
  return { eventType: `payu.${s || "unknown"}`, status: s || "unknown" };
}

/**
 * Read a single field from a parsed urlencoded body. PayU never sends
 * arrays for these, but `req.body` typing is `any`, so we coerce defensively.
 */
function readField(body: Record<string, unknown>, key: string): string {
  const v = body[key];
  if (v == null) return "";
  if (Array.isArray(v)) return v[0] != null ? String(v[0]) : "";
  return String(v);
}

export const payuAdapter: GatewayAdapter = {
  gateway: "payu",

  async createOrder(input: CreateOrderInput, creds: GatewayCredentials): Promise<CreateOrderResult> {
    const amountPaise = toIntegerMinorUnits(input.amount);
    const amountRupees = formatRupees(amountPaise);

    if (input.currency.toUpperCase() !== "INR") {
      throw new Error(
        `PayU India supports INR only; got ${input.currency}. Pick a different gateway for non-INR collections.`,
      );
    }

    // Stable, unique txnid per intent. PayU requires txnid uniqueness within
    // the merchant account; using `intent_<id>` makes it trivial to look up
    // the local row when the webhook arrives. ≤ 25 chars to stay well under
    // PayU's 100-char limit.
    const txnid = `intent_${input.intentId}`;

    const productinfo = (input.description ?? "Hospital services").slice(0, 100);
    const firstname = (input.patient?.name ?? "Patient").slice(0, 60);
    const email = input.patient?.email ?? "noreply@example.com";
    const phone = input.patient?.phone ?? "0000000000";

    // udf1 carries our intent id so support staff can grep it in the PayU
    // dashboard. udf2-5 left empty but participate in the hash.
    const udf1 = String(input.intentId);
    const udf2 = "";
    const udf3 = "";
    const udf4 = "";
    const udf5 = "";

    const hash = buildCreateHash({
      key: creds.keyId,
      txnid,
      amount: amountRupees,
      productinfo,
      firstname,
      email,
      udf1, udf2, udf3, udf4, udf5,
      salt: creds.keySecret,
    });

    const fields: PayUFormFields = {
      key: creds.keyId,
      txnid,
      amount: amountRupees,
      productinfo,
      firstname,
      email,
      phone,
      udf1, udf2, udf3, udf4, udf5,
      hash,
    };

    return {
      gatewayOrderId: txnid,
      publicKeyId: creds.keyId,
      checkoutUrl: checkoutBase(creds),
      extra: {
        // The browser renders these as <input name=... value=...> in a form
        // POSTed to checkoutUrl. surl/furl come from caller config — usually
        // the route layer adds them just before sending to the client.
        payuFields: fields,
        payuMode: creds.mode,
      },
    };
  },

  verifyWebhookSignature({ rawBody, creds }) {
    if (!creds.webhookSecret) return false;
    // PayU posts application/x-www-form-urlencoded webhook bodies. We parse
    // straight from the raw bytes so we're verifying *exactly* what hit the
    // wire (express.urlencoded would give us the same fields, but parsing
    // again here means we can't ever drift from the raw form).
    let params: URLSearchParams;
    try {
      params = new URLSearchParams(rawBody.toString("utf8"));
    } catch {
      return false;
    }
    const provided = params.get("hash");
    if (!provided) return false;

    const status = params.get("status") ?? "";
    const key = params.get("key") ?? "";
    // Bind verification to the configured merchant key. Two PayU rows in the
    // same DB (e.g. test + live, or org-wide + branch overrides) can share a
    // webhook URL; if their salts ever collide (or if an attacker replays a
    // valid webhook from another merchant they happen to share secrets with),
    // the digest alone would let the wrong row consume the event. Requiring
    // `key === creds.keyId` ensures the row that processes the webhook is the
    // one it was actually addressed to.
    if (!key || key !== creds.keyId) return false;
    const txnid = params.get("txnid") ?? "";
    const amount = params.get("amount") ?? "";
    const productinfo = params.get("productinfo") ?? "";
    const firstname = params.get("firstname") ?? "";
    const email = params.get("email") ?? "";
    const udf1 = params.get("udf1") ?? "";
    const udf2 = params.get("udf2") ?? "";
    const udf3 = params.get("udf3") ?? "";
    const udf4 = params.get("udf4") ?? "";
    const udf5 = params.get("udf5") ?? "";
    const additionalCharges = params.get("additionalCharges") ?? "";

    const expected = buildResponseHash({
      salt: creds.webhookSecret,
      status,
      udf1, udf2, udf3, udf4, udf5,
      email, firstname, productinfo, amount, txnid, key,
      additionalCharges: additionalCharges || undefined,
    });
    return timingSafeStringEq(expected, provided);
  },

  parseWebhookEvent(body) {
    // express.urlencoded() has parsed the form body for us into a plain
    // object. Coerce defensively because all field types are `any`.
    const b = (body ?? {}) as Record<string, unknown>;
    const status = readField(b, "status");
    const txnid = readField(b, "txnid");
    const mihpayid = readField(b, "mihpayid");      // PayU's payment id
    const amountStr = readField(b, "amount");
    const mode = readField(b, "mode");              // CC/DC/UPI/NB/EMI/CASH
    const errorMsg = readField(b, "error_Message") || readField(b, "field9");

    const mapped = mapPayuStatus(status);

    // PayU has no "event id" of its own — it posts the same kind of body for
    // every status update. Use the (txnid + mihpayid + status) tuple to make
    // the unique key in payment_webhook_events meaningful: a re-delivery
    // collapses to one row, but a status transition (e.g. pending → success)
    // gets its own row.
    const eventId =
      mihpayid && status
        ? `payu:${txnid}:${mihpayid}:${status}`
        : `payu:${txnid}:${status || "unknown"}`;

    const result: ParsedWebhookEvent = {
      eventId,
      eventType: mapped.eventType,
      raw: b,
      status: mapped.status,
    };
    if (txnid) result.gatewayOrderId = txnid;
    if (mihpayid) result.gatewayTxnId = mihpayid;
    result.currency = "INR";
    if (amountStr) {
      const rupees = Number(amountStr);
      if (Number.isFinite(rupees)) {
        // PayU sends rupees; we store paise.
        result.amount = Math.round(rupees * 100);
      }
    }
    if (mode) {
      // PayU codes → our `method` vocabulary.
      const m = mode.toUpperCase();
      result.method =
        m === "CC" || m === "DC" ? "card"
        : m === "UPI" ? "upi"
        : m === "NB" ? "netbanking"
        : m === "CASH" ? "wallet"
        : m.toLowerCase();
    }
    if (mapped.status === "failed" && errorMsg) {
      result.failureReason = errorMsg;
    }
    return result;
  },

  async refund(input: RefundInput, creds: GatewayCredentials): Promise<RefundResult> {
    // PayU refunds key off `mihpayid` (the gateway-assigned payment id),
    // which we store in the intent metadata when the capture webhook arrives.
    const meta = (input.intent.metadata as Record<string, unknown> | null) ?? {};
    const mihpayid = (meta.payuMihpayid ?? meta.mihpayid) as string | undefined;
    if (!mihpayid) {
      throw new Error(
        "Cannot refund: no PayU mihpayid recorded for this intent. " +
          "The capture webhook (status=success) may not have arrived yet.",
      );
    }

    const tokenId = `refund_${input.intent.id}_${Date.now()}`;
    const amountRupees =
      input.amount != null ? formatRupees(toIntegerMinorUnits(input.amount)) : "";

    // PayU "command" hash: sha512(key|command|var1|salt) — var1 is mihpayid.
    // The amount is sent as a separate field and is NOT in the hash.
    const command = "cancel_refund_transaction";
    const hash = sha512Hex(`${creds.keyId}|${command}|${mihpayid}|${creds.keySecret}`);

    const form = new URLSearchParams();
    form.set("key", creds.keyId);
    form.set("command", command);
    form.set("hash", hash);
    form.set("var1", mihpayid);
    form.set("var2", tokenId);
    if (amountRupees) form.set("var3", amountRupees);

    const r = await fetch(infoBase(creds), {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    const text = await r.text();
    if (!r.ok) {
      throw new Error(`PayU refund failed: ${r.status} ${text}`);
    }
    let json: { status?: number; msg?: string; mihpayid?: string; request_id?: string };
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`PayU refund response was not JSON: ${text.slice(0, 200)}`);
    }
    // PayU's refund API returns `status: 1` for accepted, `0` for refused.
    // The actual refund settles asynchronously and arrives later as a
    // separate webhook (status=refunded), so the immediate response is
    // "requested" / "processing" at best.
    const accepted = json.status === 1;
    return {
      gatewayRefundId: json.request_id ?? tokenId,
      status: accepted ? "processing" : "failed",
      raw: json as unknown as Record<string, unknown>,
    };
  },

  async verifyCredentials(creds): Promise<VerifyCredentialsResult> {
    // PayU has no `/balance`-style ping. The cheapest probe that exercises
    // both the key id and the salt is a `verify_payment` call with a single
    // dummy txnid: a wrong salt produces "Invalid Hash" (auth fail), a
    // valid salt produces "No transaction found" (creds OK).
    const command = "verify_payment";
    const dummy = "credverify_probe";
    const hash = sha512Hex(`${creds.keyId}|${command}|${dummy}|${creds.keySecret}`);
    const form = new URLSearchParams();
    form.set("key", creds.keyId);
    form.set("command", command);
    form.set("hash", hash);
    form.set("var1", dummy);
    try {
      const r = await fetch(infoBase(creds), {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form.toString(),
      });
      const text = await r.text();
      const lower = text.toLowerCase();
      if (lower.includes("invalid hash") || lower.includes("invalid merchant")) {
        return { ok: false, details: "PayU rejected the credentials (invalid hash / unknown merchant)." };
      }
      if (r.status >= 200 && r.status < 300) {
        // 200 with status=1 (no transactions) or status=0 + msg="no record"
        // both confirm the creds work. Don't try to parse minutiae — the
        // absence of "invalid hash" is the signal.
        return { ok: true, details: `Connected (mode: ${creds.mode}).` };
      }
      return { ok: false, details: `Unexpected response ${r.status}: ${text.slice(0, 200)}` };
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return { ok: false, details: `Network error: ${msg}` };
    }
  },
};
