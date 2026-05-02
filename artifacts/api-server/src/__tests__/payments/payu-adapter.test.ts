import { describe, it, expect, vi, afterEach } from "vitest";
import { payuAdapter, __testing as payuT } from "../../services/payments/payu-adapter";
import type { GatewayCredentials, PaymentIntent } from "../../services/payments/types";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function fakeIntent(over: Partial<PaymentIntent> = {}): PaymentIntent {
  return {
    id: 1, orgId: 1, branchId: null, status: "requires_action",
    amount: 49900, currency: "INR", gateway: "payu",
    gatewayOrderId: "txn_demo_1", description: null,
    failureReason: null, metadata: null, capturedAt: null,
    createdBy: null, createdAt: new Date(), updatedAt: new Date(),
    patientId: null, linkedEntityType: null, linkedEntityId: null,
    publicKeyId: "merchant_test",
    ...over,
  } as unknown as PaymentIntent;
}

const SECRET = "salt_test_unit";
const creds: GatewayCredentials = {
  keyId: "merchant_test",
  keySecret: SECRET,
  webhookSecret: SECRET,
  mode: "test",
};

/** Build a synthetic PayU webhook body with a valid reverse hash. */
function signedPayuFormBody(overrides: Partial<Record<string, string>> = {}): Buffer {
  const fields: Record<string, string> = {
    key: creds.keyId,
    txnid: "txn_demo_1",
    amount: "499.00",
    productinfo: "Consultation",
    firstname: "Asha",
    email: "asha@example.com",
    status: "success",
    mihpayid: "PAYU_999",
    udf1: "42",
    udf2: "",
    udf3: "",
    udf4: "",
    udf5: "",
    ...overrides,
  };
  const hash = payuT.computeReverseHash({
    key: fields.key,
    txnid: fields.txnid,
    amount: fields.amount,
    productinfo: fields.productinfo,
    firstname: fields.firstname,
    email: fields.email,
    status: fields.status,
    salt: SECRET,
    udfs: [fields.udf1, fields.udf2, fields.udf3, fields.udf4, fields.udf5],
  });
  fields.hash = hash;
  const body = new URLSearchParams(fields).toString();
  return Buffer.from(body, "utf8");
}

describe("payuAdapter.verifyWebhookSignature", () => {
  it("accepts a body whose hash field is the correct SHA-512 reverse hash", () => {
    const rawBody = signedPayuFormBody();
    expect(
      payuAdapter.verifyWebhookSignature({
        rawBody,
        headers: { "content-type": "application/x-www-form-urlencoded" },
        creds,
      }),
    ).toBe(true);
  });

  it("rejects a body whose hash was computed with the wrong salt", () => {
    const rawBody = signedPayuFormBody();
    const wrongCreds: GatewayCredentials = { ...creds, webhookSecret: "salt_attacker" };
    expect(
      payuAdapter.verifyWebhookSignature({ rawBody, headers: {}, creds: wrongCreds }),
    ).toBe(false);
  });

  it("rejects a body that has been tampered with after signing", () => {
    const rawBody = signedPayuFormBody();
    const tampered = Buffer.from(
      rawBody.toString("utf8").replace("amount=499.00", "amount=999.00"),
      "utf8",
    );
    expect(
      payuAdapter.verifyWebhookSignature({ rawBody: tampered, headers: {}, creds }),
    ).toBe(false);
  });

  it("rejects a body that omits the hash field entirely", () => {
    const params = new URLSearchParams({
      key: creds.keyId,
      txnid: "x",
      amount: "1.00",
      productinfo: "p",
      firstname: "f",
      email: "e@e.com",
      status: "success",
    });
    const rawBody = Buffer.from(params.toString(), "utf8");
    expect(
      payuAdapter.verifyWebhookSignature({ rawBody, headers: {}, creds }),
    ).toBe(false);
  });

  it("accepts a JSON-encoded webhook body (PayU also posts JSON for some accounts)", () => {
    const fields: Record<string, string> = {
      key: creds.keyId,
      txnid: "txn_json",
      amount: "10.00",
      productinfo: "P",
      firstname: "F",
      email: "e@e.com",
      status: "success",
      mihpayid: "PAYU_J",
      udf1: "",
      udf2: "",
      udf3: "",
      udf4: "",
      udf5: "",
    };
    fields.hash = payuT.computeReverseHash({
      key: fields.key,
      txnid: fields.txnid,
      amount: fields.amount,
      productinfo: fields.productinfo,
      firstname: fields.firstname,
      email: fields.email,
      status: fields.status,
      salt: SECRET,
      udfs: [fields.udf1, fields.udf2, fields.udf3, fields.udf4, fields.udf5],
    });
    const rawBody = Buffer.from(JSON.stringify(fields), "utf8");
    expect(
      payuAdapter.verifyWebhookSignature({
        rawBody,
        headers: { "content-type": "application/json" },
        creds,
      }),
    ).toBe(true);
  });

  it("verifies bodies with the additionalCharges prefix in the reverse hash", () => {
    // When PayU returns an EMI / surcharge payment the response payload
    // contains `additionalCharges`, which MUST be prepended to the reverse
    // hash input. Skipping that prefix is the most common cause of
    // intermittent verify failures in production.
    const fields: Record<string, string> = {
      key: creds.keyId,
      txnid: "txn_emi",
      amount: "499.00",
      productinfo: "EMI",
      firstname: "F",
      email: "e@e.com",
      status: "success",
      additionalCharges: "12.50",
      udf1: "",
      udf2: "",
      udf3: "",
      udf4: "",
      udf5: "",
    };
    fields.hash = payuT.computeReverseHash({
      key: fields.key,
      txnid: fields.txnid,
      amount: fields.amount,
      productinfo: fields.productinfo,
      firstname: fields.firstname,
      email: fields.email,
      status: fields.status,
      salt: SECRET,
      udfs: [fields.udf1, fields.udf2, fields.udf3, fields.udf4, fields.udf5],
      additionalCharges: fields.additionalCharges,
    });
    const rawBody = Buffer.from(new URLSearchParams(fields).toString(), "utf8");
    expect(
      payuAdapter.verifyWebhookSignature({ rawBody, headers: {}, creds }),
    ).toBe(true);
  });
});

describe("payuAdapter.parseWebhookEvent — event type normalization", () => {
  it("normalizes status=success -> payment.captured and surfaces mihpayid", () => {
    const ev = payuAdapter.parseWebhookEvent({
      key: creds.keyId,
      txnid: "txn_x",
      amount: "499.00",
      productinfo: "P",
      firstname: "F",
      email: "e@e.com",
      status: "success",
      mihpayid: "PAYU_42",
      mode: "UPI",
    });
    expect(ev.eventType).toBe("payment.captured");
    expect(ev.gatewayOrderId).toBe("txn_x");
    expect(ev.gatewayTxnId).toBe("PAYU_42");
    expect(ev.amount).toBe(49900); // major-units string converted to minor units
    expect(ev.method).toBe("UPI");
    expect(ev.status).toBe("success");
  });

  it("normalizes status=failure -> payment.failed and lifts error message", () => {
    const ev = payuAdapter.parseWebhookEvent({
      txnid: "txn_y",
      status: "failure",
      mihpayid: "PAYU_77",
      error_Message: "Card declined by issuer",
    });
    expect(ev.eventType).toBe("payment.failed");
    expect(ev.failureReason).toBe("Card declined by issuer");
  });

  it("normalizes status=refunded -> refund.processed and emits a refund id", () => {
    const ev = payuAdapter.parseWebhookEvent({
      txnid: "txn_z",
      status: "refunded",
      mihpayid: "PAYU_88",
      refund_id: "RFD_123",
      amount: "100.00",
    });
    expect(ev.eventType).toBe("refund.processed");
    expect(ev.gatewayRefundId).toBe("RFD_123");
    expect(ev.gatewayTxnId).toBe("PAYU_88");
    expect(ev.amount).toBe(10000);
  });

  it("normalizes status=refund_failed -> refund.failed", () => {
    const ev = payuAdapter.parseWebhookEvent({
      txnid: "txn_w",
      status: "refund_failed",
      mihpayid: "PAYU_99",
      refund_id: "RFD_999",
    });
    expect(ev.eventType).toBe("refund.failed");
  });

  it("emits a stable, dedup-friendly eventId per (mihpayid, status)", () => {
    const a = payuAdapter.parseWebhookEvent({
      txnid: "t",
      status: "success",
      mihpayid: "PAYU_STABLE",
    });
    const b = payuAdapter.parseWebhookEvent({
      txnid: "t",
      status: "success",
      mihpayid: "PAYU_STABLE",
    });
    expect(a.eventId).toBe(b.eventId);
  });

  it("accepts a form-urlencoded body string (passes through URLSearchParams)", () => {
    const params = new URLSearchParams({
      txnid: "t1",
      status: "success",
      mihpayid: "M1",
      amount: "5.00",
    });
    const ev = payuAdapter.parseWebhookEvent(params.toString());
    expect(ev.eventType).toBe("payment.captured");
    expect(ev.gatewayOrderId).toBe("t1");
    expect(ev.amount).toBe(500);
  });
});

describe("payuAdapter.createOrder", () => {
  it("returns a signed form payload pointing at PayU's _payment endpoint", async () => {
    const result = await payuAdapter.createOrder(
      {
        amount: 49900, // ₹499.00
        currency: "INR",
        intentId: 7,
        description: "Consultation",
        patient: { name: "Asha", email: "asha@example.com" },
        metadata: { successUrl: "https://example.com/ok", failureUrl: "https://example.com/fail" },
      },
      creds,
    );
    expect(result.gatewayOrderId).toMatch(/^int_7_/);
    expect(result.publicKeyId).toBe(creds.keyId);
    expect(result.checkoutUrl).toBe("https://test.payu.in/_payment");
    const extra = result.extra as Record<string, unknown>;
    expect(extra.amountMajor).toBe("499.00");
    expect(extra.amount).toBe(49900);
    const formFields = extra.formFields as Record<string, string>;
    // Recompute the request hash and verify it matches
    const expected = payuT.computeRequestHash({
      key: creds.keyId,
      txnid: formFields.txnid,
      amount: "499.00",
      productinfo: "Consultation",
      firstname: "Asha",
      email: "asha@example.com",
      salt: SECRET,
    });
    expect(formFields.hash).toBe(expected);
  });

  it("rejects non-integer amounts (must be minor units)", async () => {
    await expect(
      payuAdapter.createOrder(
        { amount: 4.99 as unknown as number, currency: "INR", intentId: 1 },
        creds,
      ),
    ).rejects.toThrow(/integer/);
  });
});

describe("payuAdapter — refund preconditions", () => {
  it("refuses to refund when no captured payment id is recorded yet", async () => {
    await expect(
      payuAdapter.refund(
        {
          intent: {
            id: 1,
            metadata: null,
            gatewayOrderId: "txn_x",
          } as unknown as Parameters<typeof payuAdapter.refund>[0]["intent"],
        },
        creds,
      ),
    ).rejects.toThrow(/mihpayid/);
  });
});

describe("payuAdapter.reconcileOrder", () => {
  it("returns 'unknown' without calling the gateway when intent has no gatewayOrderId", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const out = await payuAdapter.reconcileOrder!(
      { intent: fakeIntent({ gatewayOrderId: null as unknown as string }) },
      creds,
    );
    expect(out.status).toBe("unknown");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("normalises a successful PayU verify_payment response to 'succeeded'", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            status: 1,
            msg: "1 OK",
            transaction_details: {
              txn_demo_1: {
                txnid: "txn_demo_1",
                mihpayid: "PAYU_999",
                status: "success",
                amount: "499.00",
                mode: "CC",
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
    );
    const out = await payuAdapter.reconcileOrder!({ intent: fakeIntent() }, creds);
    expect(out.status).toBe("succeeded");
    expect(out.gatewayTxnId).toBe("PAYU_999");
    expect(out.amount).toBe(49900); // major→minor
    expect(out.method).toBe("CC");
  });

  it("normalises a 'failure' status to 'failed' and surfaces error_Message", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            status: 1,
            transaction_details: {
              txn_demo_1: {
                status: "failure",
                error_Message: "Insufficient funds",
              },
            },
          }),
          { status: 200 },
        ),
      ),
    );
    const out = await payuAdapter.reconcileOrder!({ intent: fakeIntent() }, creds);
    expect(out.status).toBe("failed");
    expect(out.failureReason).toBe("Insufficient funds");
  });

  it("treats 'No transaction found' (status:0) as pending, not failed", async () => {
    // PayU returns status:0 with msg "No transaction found for the txn id"
    // when the user opened checkout but never submitted. Flipping the
    // intent to failed in that case would lose the still-pending state
    // that the periodic reconciler should re-check later.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({ status: 0, msg: "No transaction found for the txn id." }),
          { status: 200 },
        ),
      ),
    );
    const out = await payuAdapter.reconcileOrder!({ intent: fakeIntent() }, creds);
    expect(out.status).toBe("pending");
  });

  it("throws on Invalid Hash so the caller can record a credential failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({ status: 0, msg: "Invalid Hash." }),
          { status: 200 },
        ),
      ),
    );
    await expect(
      payuAdapter.reconcileOrder!({ intent: fakeIntent() }, creds),
    ).rejects.toThrow(/Invalid Hash|rejected credentials/i);
  });
});
