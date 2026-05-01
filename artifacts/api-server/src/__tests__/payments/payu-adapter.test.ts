import { describe, it, expect } from "vitest";
import crypto from "crypto";
import { payuAdapter } from "../../services/payments/payu-adapter";
import type { GatewayCredentials } from "../../services/payments/types";

const KEY = "merchant_key_unit";
const SALT = "merchant_salt_unit";
const WEBHOOK_SALT = "webhook_salt_unit";

const creds: GatewayCredentials = {
  keyId: KEY,
  keySecret: SALT,
  webhookSecret: WEBHOOK_SALT,
  mode: "test",
};

function sha512Hex(s: string): string {
  return crypto.createHash("sha512").update(s, "utf8").digest("hex");
}

/**
 * Build a valid PayU webhook form-encoded body. Mirrors the reverse-order
 * checksum the adapter recomputes on the receive side.
 */
function buildWebhookBody(opts: {
  status: string;
  txnid: string;
  amount: string;
  productinfo: string;
  firstname: string;
  email: string;
  mihpayid?: string;
  mode?: string;
  errorMsg?: string;
  udf1?: string;
  udf2?: string;
  udf3?: string;
  udf4?: string;
  udf5?: string;
  salt?: string;
  additionalCharges?: string;
  overrideHash?: string;
}): string {
  const udf1 = opts.udf1 ?? "";
  const udf2 = opts.udf2 ?? "";
  const udf3 = opts.udf3 ?? "";
  const udf4 = opts.udf4 ?? "";
  const udf5 = opts.udf5 ?? "";
  const salt = opts.salt ?? WEBHOOK_SALT;

  const core =
    `${salt}|${opts.status}||||||${udf5}|${udf4}|${udf3}|${udf2}|${udf1}|` +
    `${opts.email}|${opts.firstname}|${opts.productinfo}|${opts.amount}|${opts.txnid}|${KEY}`;
  const hashInput = opts.additionalCharges ? `${opts.additionalCharges}|${core}` : core;
  const hash = opts.overrideHash ?? sha512Hex(hashInput);

  const params = new URLSearchParams();
  params.set("key", KEY);
  params.set("status", opts.status);
  params.set("txnid", opts.txnid);
  params.set("amount", opts.amount);
  params.set("productinfo", opts.productinfo);
  params.set("firstname", opts.firstname);
  params.set("email", opts.email);
  params.set("udf1", udf1);
  params.set("udf2", udf2);
  params.set("udf3", udf3);
  params.set("udf4", udf4);
  params.set("udf5", udf5);
  if (opts.mihpayid) params.set("mihpayid", opts.mihpayid);
  if (opts.mode) params.set("mode", opts.mode);
  if (opts.errorMsg) params.set("error_Message", opts.errorMsg);
  if (opts.additionalCharges) params.set("additionalCharges", opts.additionalCharges);
  params.set("hash", hash);
  return params.toString();
}

const happyBodyArgs = {
  status: "success",
  txnid: "intent_42",
  amount: "499.00",
  productinfo: "Hospital services",
  firstname: "Patient",
  email: "p@example.com",
  mihpayid: "403993715520123456",
  mode: "UPI",
  udf1: "42",
};

describe("payuAdapter.verifyWebhookSignature", () => {
  it("accepts a correctly-signed webhook body", () => {
    const body = buildWebhookBody(happyBodyArgs);
    expect(
      payuAdapter.verifyWebhookSignature({
        rawBody: Buffer.from(body, "utf8"),
        headers: {},
        creds,
      }),
    ).toBe(true);
  });

  it("rejects a body whose hash was computed with a different salt", () => {
    const body = buildWebhookBody({ ...happyBodyArgs, salt: "wrong_salt" });
    expect(
      payuAdapter.verifyWebhookSignature({
        rawBody: Buffer.from(body, "utf8"),
        headers: {},
        creds,
      }),
    ).toBe(false);
  });

  it("rejects a body whose amount was tampered with after signing", () => {
    const body = buildWebhookBody(happyBodyArgs);
    // Replace the legitimate amount on the wire without recomputing the hash.
    const tampered = body.replace("amount=499.00", "amount=1.00");
    expect(
      payuAdapter.verifyWebhookSignature({
        rawBody: Buffer.from(tampered, "utf8"),
        headers: {},
        creds,
      }),
    ).toBe(false);
  });

  it("rejects when the hash field is missing entirely", () => {
    const body = buildWebhookBody(happyBodyArgs).replace(/&hash=[a-f0-9]+/, "");
    expect(
      payuAdapter.verifyWebhookSignature({
        rawBody: Buffer.from(body, "utf8"),
        headers: {},
        creds,
      }),
    ).toBe(false);
  });

  it("rejects when the webhook secret is empty (fail-closed)", () => {
    const body = buildWebhookBody(happyBodyArgs);
    expect(
      payuAdapter.verifyWebhookSignature({
        rawBody: Buffer.from(body, "utf8"),
        headers: {},
        creds: { ...creds, webhookSecret: "" },
      }),
    ).toBe(false);
  });

  it("honours the additionalCharges branch when PayU includes it in the hash", () => {
    const body = buildWebhookBody({ ...happyBodyArgs, additionalCharges: "10.00" });
    expect(
      payuAdapter.verifyWebhookSignature({
        rawBody: Buffer.from(body, "utf8"),
        headers: {},
        creds,
      }),
    ).toBe(true);
  });

  it("verifies a multi-byte UTF-8 firstname (HMAC computed over raw bytes)", () => {
    const body = buildWebhookBody({
      ...happyBodyArgs,
      firstname: "Müller — 中文 — 🎉",
      productinfo: "Café Müller",
    });
    expect(
      payuAdapter.verifyWebhookSignature({
        rawBody: Buffer.from(body, "utf8"),
        headers: {},
        creds,
      }),
    ).toBe(true);
  });

  it("rejects when the body's `key` field doesn't match the configured merchant key (tenant binding)", () => {
    // Body is signed correctly with this merchant's salt, but the embedded
    // `key` field belongs to a different merchant. Without merchant-id
    // binding the digest alone would let the wrong row consume the event.
    const otherKey = "other_merchant_key";
    const otherCreds: GatewayCredentials = { ...creds, keyId: otherKey };
    const body = buildWebhookBody({ ...happyBodyArgs });
    expect(
      payuAdapter.verifyWebhookSignature({
        rawBody: Buffer.from(body, "utf8"),
        headers: {},
        creds: otherCreds,
      }),
    ).toBe(false);
  });

  it("rejects garbage bytes that don't parse as urlencoded", () => {
    expect(
      payuAdapter.verifyWebhookSignature({
        rawBody: Buffer.from([0x80, 0x81, 0x82, 0x83]), // raw non-form bytes (no key=value)
        headers: {},
        creds,
      }),
    ).toBe(false);
  });
});

describe("payuAdapter.parseWebhookEvent", () => {
  it("normalises status=success → payment.captured with paise amount + UPI method", () => {
    const ev = payuAdapter.parseWebhookEvent({
      status: "success",
      txnid: "intent_42",
      mihpayid: "403993715520123456",
      amount: "499.00",
      mode: "UPI",
    });
    expect(ev.eventType).toBe("payment.captured");
    expect(ev.status).toBe("succeeded");
    expect(ev.gatewayOrderId).toBe("intent_42");
    expect(ev.gatewayTxnId).toBe("403993715520123456");
    expect(ev.amount).toBe(49900);
    expect(ev.currency).toBe("INR");
    expect(ev.method).toBe("upi");
    // Stable, idempotent eventId per (txnid, mihpayid, status)
    expect(ev.eventId).toBe("payu:intent_42:403993715520123456:success");
  });

  it("normalises status=failure → payment.failed with failureReason", () => {
    const ev = payuAdapter.parseWebhookEvent({
      status: "failure",
      txnid: "intent_43",
      mihpayid: "404",
      amount: "100.00",
      mode: "CC",
      error_Message: "Card declined by issuing bank",
    });
    expect(ev.eventType).toBe("payment.failed");
    expect(ev.status).toBe("failed");
    expect(ev.method).toBe("card");
    expect(ev.failureReason).toBe("Card declined by issuing bank");
  });

  it("normalises status=userCancelled → payment.failed with status=cancelled", () => {
    const ev = payuAdapter.parseWebhookEvent({
      status: "userCancelled",
      txnid: "intent_44",
      amount: "100.00",
    });
    expect(ev.eventType).toBe("payment.failed");
    expect(ev.status).toBe("cancelled");
  });

  it("normalises status=pending → payment.authorized (intermediate)", () => {
    const ev = payuAdapter.parseWebhookEvent({
      status: "pending",
      txnid: "intent_45",
      amount: "200.00",
      mode: "NB",
    });
    expect(ev.eventType).toBe("payment.authorized");
    expect(ev.status).toBe("processing");
    expect(ev.method).toBe("netbanking");
  });

  it("preserves arbitrary status as phonepe-like passthrough without crashing", () => {
    const ev = payuAdapter.parseWebhookEvent({
      status: "captured", // not a normal PayU status
      txnid: "intent_46",
      amount: "50.00",
    });
    expect(ev.eventType).toBe("payu.captured");
    expect(ev.status).toBe("captured");
  });

  it("handles a missing mihpayid gracefully (e.g. early failure before PayU assigns one)", () => {
    const ev = payuAdapter.parseWebhookEvent({
      status: "failure",
      txnid: "intent_47",
      amount: "10.00",
      error_Message: "Bank gateway timeout",
    });
    expect(ev.gatewayOrderId).toBe("intent_47");
    expect(ev.gatewayTxnId).toBeUndefined();
    // EventId still deterministic from (txnid, status)
    expect(ev.eventId).toBe("payu:intent_47:failure");
  });

  it("coerces array-valued form fields (defensive against form-parser quirks)", () => {
    const ev = payuAdapter.parseWebhookEvent({
      status: ["success"],
      txnid: ["intent_48"],
      mihpayid: ["MID_48"],
      amount: ["1.50"],
      mode: ["DC"],
    });
    expect(ev.eventType).toBe("payment.captured");
    expect(ev.amount).toBe(150);
    expect(ev.method).toBe("card");
    expect(ev.gatewayOrderId).toBe("intent_48");
    expect(ev.gatewayTxnId).toBe("MID_48");
  });
});

describe("payuAdapter.createOrder", () => {
  it("rejects non-INR currencies", async () => {
    await expect(
      payuAdapter.createOrder(
        { amount: 49900, currency: "USD", intentId: 1 },
        creds,
      ),
    ).rejects.toThrow(/INR only/i);
  });

  it("rejects non-integer or negative paise amounts", async () => {
    await expect(
      payuAdapter.createOrder(
        { amount: 1.5, currency: "INR", intentId: 1 },
        creds,
      ),
    ).rejects.toThrow(/non-negative integer/);
    await expect(
      payuAdapter.createOrder(
        { amount: -1, currency: "INR", intentId: 1 },
        creds,
      ),
    ).rejects.toThrow(/non-negative integer/);
  });

  it("returns a stable txnid + checkoutUrl + form fields with a recomputable hash", async () => {
    const result = await payuAdapter.createOrder(
      {
        amount: 49900,
        currency: "INR",
        intentId: 99,
        description: "Consultation",
        patient: { id: 7, name: "Asha", email: "asha@example.com", phone: "9999999999" },
      },
      creds,
    );
    expect(result.gatewayOrderId).toBe("intent_99");
    expect(result.publicKeyId).toBe(KEY);
    expect(result.checkoutUrl).toBe("https://test.payu.in/_payment");
    const fields = (result.extra as { payuFields?: Record<string, string> }).payuFields!;
    expect(fields).toBeTruthy();
    expect(fields.amount).toBe("499.00");
    expect(fields.txnid).toBe("intent_99");
    expect(fields.firstname).toBe("Asha");
    expect(fields.email).toBe("asha@example.com");
    expect(fields.udf1).toBe("99");
    // Recompute the create hash and assert byte equality with what the
    // adapter shipped. Field layout (PayU classic): key | txnid | amount |
    // productinfo | firstname | email | udf1 | udf2 | udf3 | udf4 | udf5 |
    // <6 empty separators for udf6..udf10> | SALT. With only udf1 populated
    // ("99") the tail is 4 empty udf separators + 6 placeholder pipes = 10
    // pipes between "99" and SALT.
    const canonical = sha512Hex(
      `${KEY}|intent_99|499.00|Consultation|Asha|asha@example.com|99||||||||||${SALT}`,
    );
    expect(fields.hash).toBe(canonical);
  });

  it("uses live checkout URL when creds are in live mode", async () => {
    const result = await payuAdapter.createOrder(
      { amount: 100, currency: "INR", intentId: 1 },
      { ...creds, mode: "live" },
    );
    expect(result.checkoutUrl).toBe("https://secure.payu.in/_payment");
  });
});

describe("payuAdapter.refund", () => {
  it("throws a clear error if no mihpayid is recorded on the intent", async () => {
    await expect(
      payuAdapter.refund(
        {
          intent: {
            id: 1,
            gatewayOrderId: "intent_1",
            metadata: null,
            amount: 1000,
          } as any,
          amount: 1000,
        },
        creds,
      ),
    ).rejects.toThrow(/mihpayid/i);
  });
});
