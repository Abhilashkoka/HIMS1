import { describe, it, expect } from "vitest";
import crypto from "crypto";
import { phonepeAdapter } from "../../services/payments/phonepe-adapter";
import type { GatewayCredentials } from "../../services/payments/types";

const MERCHANT_ID = "MERCHANTUAT";
const SALT_KEY = "salt_key_unit_test";
const SALT_INDEX = "1";

const creds: GatewayCredentials = {
  keyId: MERCHANT_ID,
  keySecret: `${SALT_KEY}:${SALT_INDEX}`,
  webhookSecret: `${SALT_KEY}:${SALT_INDEX}`,
  mode: "test",
};

function sha256Hex(s: string): string {
  return crypto.createHash("sha256").update(s, "utf8").digest("hex");
}

/**
 * Encode a PhonePe-shaped status payload as the base64 `response` field they
 * push in webhook bodies, and produce the X-VERIFY header that signs it.
 */
function buildWebhookPayload(opts: {
  code: string;
  state?: string;
  merchantTransactionId?: string;
  transactionId?: string;
  amount?: number;
  paymentInstrumentType?: string;
  message?: string;
  responseCode?: string;
  saltKey?: string;
  saltIndex?: string;
}): { rawBody: Buffer; headers: Record<string, string>; body: { response: string } } {
  const inner = {
    success: opts.code === "PAYMENT_SUCCESS",
    code: opts.code,
    message: opts.message ?? opts.code,
    data: {
      merchantId: MERCHANT_ID,
      merchantTransactionId: opts.merchantTransactionId ?? "intent_77_abcd",
      transactionId: opts.transactionId,
      amount: opts.amount,
      state: opts.state ?? opts.code,
      responseCode: opts.responseCode ?? opts.code,
      paymentInstrument: opts.paymentInstrumentType
        ? { type: opts.paymentInstrumentType }
        : undefined,
    },
  };
  const response = Buffer.from(JSON.stringify(inner), "utf8").toString("base64");
  const sk = opts.saltKey ?? SALT_KEY;
  const si = opts.saltIndex ?? SALT_INDEX;
  const digest = sha256Hex(response + sk);
  const body = { response };
  return {
    rawBody: Buffer.from(JSON.stringify(body), "utf8"),
    headers: { "x-verify": `${digest}###${si}` },
    body,
  };
}

describe("phonepeAdapter.verifyWebhookSignature", () => {
  it("accepts a correctly-signed webhook body", () => {
    const { rawBody, headers } = buildWebhookPayload({ code: "PAYMENT_SUCCESS" });
    expect(
      phonepeAdapter.verifyWebhookSignature({ rawBody, headers, creds }),
    ).toBe(true);
  });

  it("rejects when the digest was computed with a different salt key", () => {
    const { rawBody, headers } = buildWebhookPayload({
      code: "PAYMENT_SUCCESS",
      saltKey: "wrong_key",
    });
    expect(
      phonepeAdapter.verifyWebhookSignature({ rawBody, headers, creds }),
    ).toBe(false);
  });

  it("accepts when only the salt index in the header changes (digest still wins)", () => {
    // Per the adapter's comment, salt-index mismatch is informational only —
    // the digest must still match. This locks that behaviour in.
    const { rawBody, headers } = buildWebhookPayload({
      code: "PAYMENT_SUCCESS",
      saltIndex: "9", // header claims index 9, env still says index 1
    });
    expect(
      phonepeAdapter.verifyWebhookSignature({ rawBody, headers, creds }),
    ).toBe(true);
  });

  it("rejects when the X-VERIFY header is missing", () => {
    const { rawBody } = buildWebhookPayload({ code: "PAYMENT_SUCCESS" });
    expect(
      phonepeAdapter.verifyWebhookSignature({ rawBody, headers: {}, creds }),
    ).toBe(false);
  });

  it("rejects when the X-VERIFY header is malformed (no '###' separator)", () => {
    const { rawBody } = buildWebhookPayload({ code: "PAYMENT_SUCCESS" });
    expect(
      phonepeAdapter.verifyWebhookSignature({
        rawBody,
        headers: { "x-verify": "deadbeef" },
        creds,
      }),
    ).toBe(false);
  });

  it("rejects when webhookSecret is empty (fail-closed)", () => {
    const { rawBody, headers } = buildWebhookPayload({ code: "PAYMENT_SUCCESS" });
    expect(
      phonepeAdapter.verifyWebhookSignature({
        rawBody,
        headers,
        creds: { ...creds, webhookSecret: "" },
      }),
    ).toBe(false);
  });

  it("rejects a body whose `response` field was tampered after signing", () => {
    const { headers } = buildWebhookPayload({ code: "PAYMENT_SUCCESS" });
    const tampered = Buffer.from(
      JSON.stringify({ response: "AAAAAAAA" }),
      "utf8",
    );
    expect(
      phonepeAdapter.verifyWebhookSignature({ rawBody: tampered, headers, creds }),
    ).toBe(false);
  });

  it("rejects a body that isn't valid JSON", () => {
    const { headers } = buildWebhookPayload({ code: "PAYMENT_SUCCESS" });
    expect(
      phonepeAdapter.verifyWebhookSignature({
        rawBody: Buffer.from("not-json"),
        headers,
        creds,
      }),
    ).toBe(false);
  });

  it("rejects a body where `response` is missing or non-string", () => {
    const { headers } = buildWebhookPayload({ code: "PAYMENT_SUCCESS" });
    const noResponse = Buffer.from(JSON.stringify({ other: "field" }), "utf8");
    expect(
      phonepeAdapter.verifyWebhookSignature({
        rawBody: noResponse,
        headers,
        creds,
      }),
    ).toBe(false);
    const wrongType = Buffer.from(JSON.stringify({ response: 42 }), "utf8");
    expect(
      phonepeAdapter.verifyWebhookSignature({
        rawBody: wrongType,
        headers,
        creds,
      }),
    ).toBe(false);
  });

  it("rejects when the decoded `data.merchantId` doesn't match the configured merchantId (tenant binding)", () => {
    // Body is digest-valid for this salt, but the inner payload addresses a
    // different merchantId. Without binding, two PhonePe rows that share a
    // salt key would both accept the same webhook.
    const inner = {
      success: true,
      code: "PAYMENT_SUCCESS",
      message: "ok",
      data: { merchantId: "SOMEONE_ELSE", merchantTransactionId: "intent_77_abcd", amount: 100 },
    };
    const response = Buffer.from(JSON.stringify(inner), "utf8").toString("base64");
    const digest = sha256Hex(response + SALT_KEY);
    const rawBody = Buffer.from(JSON.stringify({ response }), "utf8");
    const headers = { "x-verify": `${digest}###${SALT_INDEX}` };
    expect(
      phonepeAdapter.verifyWebhookSignature({ rawBody, headers, creds }),
    ).toBe(false);
  });

  it("rejects when the inner base64 payload isn't valid JSON (fail-closed)", () => {
    // Digest matches, but inner payload is garbage. Could be a malformed
    // PhonePe message or an attacker probing — either way, refuse it.
    const response = Buffer.from("not-json", "utf8").toString("base64");
    const digest = sha256Hex(response + SALT_KEY);
    const rawBody = Buffer.from(JSON.stringify({ response }), "utf8");
    const headers = { "x-verify": `${digest}###${SALT_INDEX}` };
    expect(
      phonepeAdapter.verifyWebhookSignature({ rawBody, headers, creds }),
    ).toBe(false);
  });

  it("accepts when decoded payload omits merchantId (older format / partial responses)", () => {
    // PhonePe occasionally sends payloads without data.merchantId for some
    // event types. We don't reject those — only an explicit *mismatch* fails.
    const inner = { success: true, code: "PAYMENT_PENDING", message: "pending", data: {} };
    const response = Buffer.from(JSON.stringify(inner), "utf8").toString("base64");
    const digest = sha256Hex(response + SALT_KEY);
    const rawBody = Buffer.from(JSON.stringify({ response }), "utf8");
    const headers = { "x-verify": `${digest}###${SALT_INDEX}` };
    expect(
      phonepeAdapter.verifyWebhookSignature({ rawBody, headers, creds }),
    ).toBe(true);
  });

  it("works when the webhook secret env var has no salt index suffix (defaults to 1)", () => {
    // parseSalt should default the index to "1" when the secret has no colon.
    // Build a body signed with index "1" and verify against creds whose
    // webhookSecret omits the suffix entirely.
    const { rawBody, headers } = buildWebhookPayload({ code: "PAYMENT_SUCCESS" });
    expect(
      phonepeAdapter.verifyWebhookSignature({
        rawBody,
        headers,
        creds: { ...creds, webhookSecret: SALT_KEY },
      }),
    ).toBe(true);
  });
});

describe("phonepeAdapter.parseWebhookEvent", () => {
  it("decodes PAYMENT_SUCCESS → payment.captured with paise + UPI method", () => {
    const { body } = buildWebhookPayload({
      code: "PAYMENT_SUCCESS",
      merchantTransactionId: "intent_77_abcd",
      transactionId: "T2406281234567890",
      amount: 49900,
      paymentInstrumentType: "UPI",
    });
    const ev = phonepeAdapter.parseWebhookEvent(body);
    expect(ev.eventType).toBe("payment.captured");
    expect(ev.status).toBe("succeeded");
    expect(ev.gatewayOrderId).toBe("intent_77_abcd");
    expect(ev.gatewayTxnId).toBe("T2406281234567890");
    expect(ev.amount).toBe(49900);
    expect(ev.currency).toBe("INR");
    expect(ev.method).toBe("upi");
    expect(ev.eventId).toContain("intent_77_abcd");
    expect(ev.eventId).toContain("T2406281234567890");
  });

  it("maps PAYMENT_PENDING → payment.authorized (intermediate)", () => {
    const { body } = buildWebhookPayload({
      code: "PAYMENT_PENDING",
      merchantTransactionId: "intent_77_abcd",
      amount: 100,
    });
    const ev = phonepeAdapter.parseWebhookEvent(body);
    expect(ev.eventType).toBe("payment.authorized");
    expect(ev.status).toBe("processing");
  });

  it("maps PAYMENT_ERROR/PAYMENT_DECLINED/PAYMENT_CANCELLED/TIMED_OUT → payment.failed with reason", () => {
    for (const code of ["PAYMENT_ERROR", "PAYMENT_DECLINED", "PAYMENT_CANCELLED", "TIMED_OUT"]) {
      const { body } = buildWebhookPayload({
        code,
        message: `Bank says ${code}`,
        amount: 100,
      });
      const ev = phonepeAdapter.parseWebhookEvent(body);
      expect(ev.eventType).toBe("payment.failed");
      expect(ev.status).toBe("failed");
      expect(ev.failureReason).toBe(`Bank says ${code}`);
    }
  });

  it("preserves unknown PhonePe codes as `phonepe.<code>` passthrough", () => {
    const { body } = buildWebhookPayload({ code: "WEIRD_NEW_STATE" });
    const ev = phonepeAdapter.parseWebhookEvent(body);
    expect(ev.eventType).toBe("phonepe.weird_new_state");
    expect(ev.status).toBe("weird_new_state");
  });

  it("normalises payment instrument types CARD/NETBANKING/ACCOUNT", () => {
    const cases: Array<[string, string]> = [
      ["CARD", "card"],
      ["NETBANKING", "netbanking"],
      ["ACCOUNT", "netbanking"],
      ["UPI", "upi"],
    ];
    for (const [type, expected] of cases) {
      const { body } = buildWebhookPayload({
        code: "PAYMENT_SUCCESS",
        amount: 100,
        paymentInstrumentType: type,
      });
      expect(phonepeAdapter.parseWebhookEvent(body).method).toBe(expected);
    }
  });

  it("handles a body with no decodable response (defaults to UNKNOWN)", () => {
    const ev = phonepeAdapter.parseWebhookEvent({});
    expect(ev.eventType).toBe("phonepe.unknown");
    expect(ev.status).toBe("unknown");
    expect(ev.gatewayOrderId).toBeUndefined();
  });

  it("handles a response field that isn't valid base64 JSON", () => {
    const ev = phonepeAdapter.parseWebhookEvent({ response: "not-base64-json!@#" });
    expect(ev.eventType).toBe("phonepe.unknown");
    expect(ev.status).toBe("unknown");
  });
});

describe("phonepeAdapter.createOrder", () => {
  it("rejects non-INR currencies", async () => {
    await expect(
      phonepeAdapter.createOrder(
        { amount: 100, currency: "USD", intentId: 1 },
        creds,
      ),
    ).rejects.toThrow(/INR only/i);
  });

  it("rejects non-integer paise amounts", async () => {
    await expect(
      phonepeAdapter.createOrder(
        { amount: 1.5, currency: "INR", intentId: 1 },
        creds,
      ),
    ).rejects.toThrow(/non-negative integer/);
  });
});

describe("phonepeAdapter.refund", () => {
  it("throws if the intent has no recorded gatewayOrderId", async () => {
    await expect(
      phonepeAdapter.refund(
        {
          intent: {
            id: 1,
            gatewayOrderId: null,
            metadata: null,
            amount: 1000,
          } as any,
          amount: 1000,
        },
        creds,
      ),
    ).rejects.toThrow(/merchantTransactionId/);
  });

  it("throws if neither input.amount nor intent.amount is positive", async () => {
    await expect(
      phonepeAdapter.refund(
        {
          intent: {
            id: 1,
            gatewayOrderId: "intent_1_abcd",
            metadata: null,
            amount: 0,
          } as any,
        },
        creds,
      ),
    ).rejects.toThrow(/positive integer/);
  });
});
