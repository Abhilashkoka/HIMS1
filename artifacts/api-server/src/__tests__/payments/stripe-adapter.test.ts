import { describe, it, expect } from "vitest";
import crypto from "crypto";
import { stripeAdapter } from "../../services/payments/stripe-adapter";
import type { GatewayCredentials } from "../../services/payments/types";

const SECRET = "whsec_test_unit";
const creds: GatewayCredentials = {
  keyId: "pk_test_unit",
  keySecret: "sk_test_unit",
  webhookSecret: SECRET,
  mode: "test",
};

function signedHeader(rawBody: string | Buffer, secret: string, t = Math.floor(Date.now() / 1000)): string {
  const body = typeof rawBody === "string" ? Buffer.from(rawBody, "utf8") : rawBody;
  const sig = crypto
    .createHmac("sha256", secret)
    .update(Buffer.concat([Buffer.from(`${t}.`, "utf8"), body]))
    .digest("hex");
  return `t=${t},v1=${sig}`;
}

describe("stripeAdapter.verifyWebhookSignature", () => {
  const body = JSON.stringify({ id: "evt_1", type: "payment_intent.succeeded", data: { object: { id: "pi_1" } } });

  it("accepts a freshly-signed payload", () => {
    const header = signedHeader(body, SECRET);
    expect(
      stripeAdapter.verifyWebhookSignature({
        rawBody: Buffer.from(body, "utf8"),
        headers: { "stripe-signature": header },
        creds,
      }),
    ).toBe(true);
  });

  it("rejects a payload signed with a different secret", () => {
    const header = signedHeader(body, "whsec_wrong_secret");
    expect(
      stripeAdapter.verifyWebhookSignature({
        rawBody: Buffer.from(body, "utf8"),
        headers: { "stripe-signature": header },
        creds,
      }),
    ).toBe(false);
  });

  it("rejects a payload whose body has been tampered with after signing", () => {
    const header = signedHeader(body, SECRET);
    const tamperedBody = body.replace('"pi_1"', '"pi_attacker"');
    expect(
      stripeAdapter.verifyWebhookSignature({
        rawBody: Buffer.from(tamperedBody, "utf8"),
        headers: { "stripe-signature": header },
        creds,
      }),
    ).toBe(false);
  });

  it("rejects a stale signature outside the 5-minute replay window", () => {
    const tenMinAgo = Math.floor(Date.now() / 1000) - 600;
    const header = signedHeader(body, SECRET, tenMinAgo);
    expect(
      stripeAdapter.verifyWebhookSignature({
        rawBody: Buffer.from(body, "utf8"),
        headers: { "stripe-signature": header },
        creds,
      }),
    ).toBe(false);
  });

  it("accepts a slightly future-dated signature (asymmetric clock-skew tolerance)", () => {
    // 60s in the future — represents normal clock skew between Stripe edge and our server.
    // The asymmetric replay check rejects only too-old, never future.
    const sixtySecAhead = Math.floor(Date.now() / 1000) + 60;
    const header = signedHeader(body, SECRET, sixtySecAhead);
    expect(
      stripeAdapter.verifyWebhookSignature({
        rawBody: Buffer.from(body, "utf8"),
        headers: { "stripe-signature": header },
        creds,
      }),
    ).toBe(true);
  });

  it("rejects a missing Stripe-Signature header", () => {
    expect(
      stripeAdapter.verifyWebhookSignature({
        rawBody: Buffer.from(body, "utf8"),
        headers: {},
        creds,
      }),
    ).toBe(false);
  });

  it("accepts a multi-v1 rotation header where one signature matches", () => {
    const t = Math.floor(Date.now() / 1000);
    const realSig = crypto
      .createHmac("sha256", SECRET)
      .update(Buffer.concat([Buffer.from(`${t}.`, "utf8"), Buffer.from(body, "utf8")]))
      .digest("hex");
    const header = `t=${t},v1=baadbaadbaadbaadbaadbaadbaadbaadbaadbaadbaadbaadbaadbaadbaadbaad,v1=${realSig}`;
    expect(
      stripeAdapter.verifyWebhookSignature({
        rawBody: Buffer.from(body, "utf8"),
        headers: { "stripe-signature": header },
        creds,
      }),
    ).toBe(true);
  });

  it("rejects a multi-v1 header where every signature is bogus", () => {
    const t = Math.floor(Date.now() / 1000);
    const header = `t=${t},v1=baadbaadbaadbaadbaadbaadbaadbaadbaadbaadbaadbaadbaadbaadbaadbaad,v1=feedfeedfeedfeedfeedfeedfeedfeedfeedfeedfeedfeedfeedfeedfeedfeed`;
    expect(
      stripeAdapter.verifyWebhookSignature({
        rawBody: Buffer.from(body, "utf8"),
        headers: { "stripe-signature": header },
        creds,
      }),
    ).toBe(false);
  });

  it("verifies multi-byte UTF-8 bodies (HMAC must be over raw bytes, not re-encoded)", () => {
    const utf8Body = JSON.stringify({
      id: "evt_utf",
      type: "payment_intent.succeeded",
      data: { object: { id: "pi_utf", description: "Café Müller — 中文 — 🎉" } },
    });
    const header = signedHeader(utf8Body, SECRET);
    expect(
      stripeAdapter.verifyWebhookSignature({
        rawBody: Buffer.from(utf8Body, "utf8"),
        headers: { "stripe-signature": header },
        creds,
      }),
    ).toBe(true);
  });
});

describe("stripeAdapter.parseWebhookEvent — gatewayTxnId stability", () => {
  // The (gateway, gatewayTxnId) unique index on payment_transactions means
  // the *same* PaymentIntent re-delivered must always normalize to the same
  // txn id, otherwise idempotency breaks.
  it("prefers pi.latest_charge over the (unordered) charges.data array", () => {
    const ev = stripeAdapter.parseWebhookEvent({
      id: "evt_a",
      type: "payment_intent.succeeded",
      data: {
        object: {
          id: "pi_stable",
          amount_received: 5000,
          currency: "usd",
          latest_charge: "ch_LATEST_STABLE",
          charges: { data: [{ id: "ch_FIRST_IN_ARRAY", payment_method_details: { type: "card" } }] },
        },
      },
    });
    expect(ev.gatewayTxnId).toBe("ch_LATEST_STABLE");
    // Method still extracted from the expanded charge object
    expect(ev.method).toBe("card");
  });

  it("handles latest_charge sent as an inline object instead of a string id", () => {
    const ev = stripeAdapter.parseWebhookEvent({
      id: "evt_b",
      type: "payment_intent.succeeded",
      data: {
        object: {
          id: "pi_inline",
          amount_received: 200,
          currency: "usd",
          latest_charge: { id: "ch_INLINE" },
        },
      },
    });
    expect(ev.gatewayTxnId).toBe("ch_INLINE");
  });

  it("falls back to expanded charges.data[0].id when latest_charge is absent", () => {
    const ev = stripeAdapter.parseWebhookEvent({
      id: "evt_c",
      type: "payment_intent.succeeded",
      data: {
        object: {
          id: "pi_nolatest",
          amount: 1000,
          currency: "usd",
          charges: { data: [{ id: "ch_FALLBACK" }] },
        },
      },
    });
    expect(ev.gatewayTxnId).toBe("ch_FALLBACK");
  });

  it("falls back to the PaymentIntent id when no charge information is present at all", () => {
    const ev = stripeAdapter.parseWebhookEvent({
      id: "evt_d",
      type: "payment_intent.succeeded",
      data: { object: { id: "pi_solo", amount: 500, currency: "usd" } },
    });
    expect(ev.gatewayTxnId).toBe("pi_solo");
  });
});

describe("stripeAdapter.parseWebhookEvent — event type normalization", () => {
  it("normalizes payment_intent.succeeded -> payment.captured (succeeded)", () => {
    const ev = stripeAdapter.parseWebhookEvent({
      id: "e",
      type: "payment_intent.succeeded",
      data: { object: { id: "pi_x", amount_received: 1234, currency: "inr", latest_charge: "ch_x" } },
    });
    expect(ev.eventType).toBe("payment.captured");
    expect(ev.status).toBe("succeeded");
    expect(ev.amount).toBe(1234);
    expect(ev.currency).toBe("INR");
    expect(ev.gatewayOrderId).toBe("pi_x");
    expect(ev.gatewayTxnId).toBe("ch_x");
  });

  it("normalizes payment_intent.amount_capturable_updated -> payment.authorized", () => {
    const ev = stripeAdapter.parseWebhookEvent({
      id: "e",
      type: "payment_intent.amount_capturable_updated",
      data: { object: { id: "pi_a", amount: 999, currency: "usd" } },
    });
    expect(ev.eventType).toBe("payment.authorized");
  });

  it("normalizes payment_intent.payment_failed -> payment.failed and surfaces last_payment_error", () => {
    const ev = stripeAdapter.parseWebhookEvent({
      id: "e",
      type: "payment_intent.payment_failed",
      data: { object: { id: "pi_fail", last_payment_error: { message: "Your card was declined." } } },
    });
    expect(ev.eventType).toBe("payment.failed");
    expect(ev.status).toBe("failed");
    expect(ev.failureReason).toBe("Your card was declined.");
  });

  it("normalizes payment_intent.canceled -> payment.failed", () => {
    const ev = stripeAdapter.parseWebhookEvent({
      id: "e",
      type: "payment_intent.canceled",
      data: { object: { id: "pi_cancel" } },
    });
    expect(ev.eventType).toBe("payment.failed");
  });

  it("normalizes charge.refunded -> refund.processed (succeeded) and links refund.id + PI", () => {
    const ev = stripeAdapter.parseWebhookEvent({
      id: "e",
      type: "charge.refunded",
      data: {
        object: {
          id: "ch_r",
          payment_intent: "pi_for_refund",
          currency: "usd",
          refunds: { data: [{ id: "re_111", amount: 2000, currency: "usd", status: "succeeded" }] },
        },
      },
    });
    expect(ev.eventType).toBe("refund.processed");
    expect(ev.status).toBe("succeeded");
    expect(ev.gatewayRefundId).toBe("re_111");
    expect(ev.gatewayOrderId).toBe("pi_for_refund");
    expect(ev.amount).toBe(2000);
  });

  it("normalizes charge.refund.updated by inner refund status (succeeded -> processed)", () => {
    const ev = stripeAdapter.parseWebhookEvent({
      id: "e",
      type: "charge.refund.updated",
      data: { object: { id: "re_222", payment_intent: "pi_y", amount: 500, currency: "usd", status: "succeeded" } },
    });
    expect(ev.eventType).toBe("refund.processed");
    expect(ev.status).toBe("succeeded");
    expect(ev.gatewayRefundId).toBe("re_222");
  });

  it("normalizes charge.refund.updated with status=failed -> refund.failed", () => {
    const ev = stripeAdapter.parseWebhookEvent({
      id: "e",
      type: "charge.refund.updated",
      data: { object: { id: "re_333", payment_intent: "pi_z", status: "failed" } },
    });
    expect(ev.eventType).toBe("refund.failed");
    expect(ev.status).toBe("failed");
  });

  it("normalizes charge.refund.updated with status=canceled -> refund.failed (treated as terminal non-success)", () => {
    const ev = stripeAdapter.parseWebhookEvent({
      id: "e",
      type: "charge.refund.updated",
      data: { object: { id: "re_444", payment_intent: "pi_w", status: "canceled" } },
    });
    expect(ev.eventType).toBe("refund.failed");
  });

  it("preserves event id and emits a generic eventType for unknown Stripe events (no crash)", () => {
    const ev = stripeAdapter.parseWebhookEvent({
      id: "evt_unknown",
      type: "customer.subscription.trial_will_end",
      data: { object: { id: "sub_x" } },
    });
    expect(ev.eventId).toBe("evt_unknown");
    // Pass-through eventType should be the original string so downstream
    // logging / debugging can see what came in.
    expect(ev.eventType).toBe("customer.subscription.trial_will_end");
  });
});
