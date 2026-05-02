import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import crypto from "crypto";
import { phonepeAdapter, __testing as phonepeT } from "../../services/payments/phonepe-adapter";
import type { GatewayCredentials, PaymentIntent } from "../../services/payments/types";

function fakeIntent(over: Partial<PaymentIntent> = {}): PaymentIntent {
  return {
    id: 1, orgId: 1, branchId: null, status: "requires_action",
    amount: 49900, currency: "INR", gateway: "phonepe",
    gatewayOrderId: "MERCHANT_TXN_001", description: null,
    failureReason: null, metadata: null, capturedAt: null,
    createdBy: null, createdAt: new Date(), updatedAt: new Date(),
    patientId: null, linkedEntityType: null, linkedEntityId: null,
    publicKeyId: "PGTESTPAYUAT",
    ...over,
  } as unknown as PaymentIntent;
}

const SALT_KEY = "salt_key_unit";
const WEBHOOK_SECRET = "salt_key_unit"; // PhonePe convention: webhook secret == salt key
const SALT_INDEX = "1";

const creds: GatewayCredentials = {
  keyId: "PGTESTPAYUAT",
  keySecret: SALT_KEY,
  webhookSecret: WEBHOOK_SECRET,
  mode: "test",
};

beforeEach(() => {
  process.env.PHONEPE_SALT_INDEX = SALT_INDEX;
});

afterEach(() => {
  delete process.env.PHONEPE_SALT_INDEX;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Build a synthetic PhonePe S2S envelope with a valid X-VERIFY header. */
function signedPhonePeCallback(
  inner: Record<string, unknown>,
  opts: { saltKey?: string; saltIndex?: string } = {},
): { rawBody: Buffer; xVerify: string } {
  const base64Payload = Buffer.from(JSON.stringify(inner), "utf8").toString("base64");
  const sk = opts.saltKey ?? WEBHOOK_SECRET;
  const si = opts.saltIndex ?? SALT_INDEX;
  const sig = crypto.createHash("sha256").update(base64Payload + sk, "utf8").digest("hex");
  return {
    rawBody: Buffer.from(JSON.stringify({ response: base64Payload }), "utf8"),
    xVerify: `${sig}###${si}`,
  };
}

describe("phonepeAdapter.verifyWebhookSignature", () => {
  const innerSuccess = {
    success: true,
    code: "PAYMENT_SUCCESS",
    message: "Your request has been successfully completed.",
    data: {
      merchantId: creds.keyId,
      merchantTransactionId: "int_42_abcd",
      transactionId: "T2401",
      amount: 49900,
      state: "COMPLETED",
      paymentInstrument: { type: "UPI", utr: "U123" },
    },
  };

  it("accepts an envelope whose X-VERIFY matches sha256(base64Payload + saltKey)###saltIndex", () => {
    const { rawBody, xVerify } = signedPhonePeCallback(innerSuccess);
    expect(
      phonepeAdapter.verifyWebhookSignature({
        rawBody,
        headers: { "x-verify": xVerify },
        creds,
      }),
    ).toBe(true);
  });

  it("rejects an envelope signed with a different salt key", () => {
    const { rawBody, xVerify } = signedPhonePeCallback(innerSuccess, { saltKey: "salt_attacker" });
    expect(
      phonepeAdapter.verifyWebhookSignature({
        rawBody,
        headers: { "x-verify": xVerify },
        creds,
      }),
    ).toBe(false);
  });

  it("rejects an envelope whose response payload was swapped after signing", () => {
    const { xVerify } = signedPhonePeCallback(innerSuccess);
    const tamperedInner = { ...innerSuccess, data: { ...innerSuccess.data, amount: 999_900 } };
    const tamperedBase64 = Buffer.from(JSON.stringify(tamperedInner), "utf8").toString("base64");
    const tamperedRaw = Buffer.from(JSON.stringify({ response: tamperedBase64 }), "utf8");
    expect(
      phonepeAdapter.verifyWebhookSignature({
        rawBody: tamperedRaw,
        headers: { "x-verify": xVerify },
        creds,
      }),
    ).toBe(false);
  });

  it("rejects an envelope whose X-VERIFY uses a stale salt index", () => {
    // Even if the hash is correct, a mismatched salt index must be refused
    // — otherwise an attacker holding a deprecated salt could replay calls
    // with an unexpected index.
    const { rawBody, xVerify } = signedPhonePeCallback(innerSuccess, { saltIndex: "9" });
    expect(
      phonepeAdapter.verifyWebhookSignature({
        rawBody,
        headers: { "x-verify": xVerify },
        creds,
      }),
    ).toBe(false);
  });

  it("rejects a missing X-VERIFY header", () => {
    const { rawBody } = signedPhonePeCallback(innerSuccess);
    expect(
      phonepeAdapter.verifyWebhookSignature({ rawBody, headers: {}, creds }),
    ).toBe(false);
  });

  it("rejects a body that is not the documented {response: base64} envelope", () => {
    const rawBody = Buffer.from(JSON.stringify({ payload: "garbage" }), "utf8");
    expect(
      phonepeAdapter.verifyWebhookSignature({
        rawBody,
        headers: { "x-verify": "deadbeef###1" },
        creds,
      }),
    ).toBe(false);
  });
});

describe("phonepeAdapter.parseWebhookEvent — event type normalization", () => {
  function envelope(inner: Record<string, unknown>): { response: string } {
    return { response: Buffer.from(JSON.stringify(inner), "utf8").toString("base64") };
  }

  it("normalizes PAYMENT_SUCCESS -> payment.captured and surfaces transactionId", () => {
    const ev = phonepeAdapter.parseWebhookEvent(
      envelope({
        success: true,
        code: "PAYMENT_SUCCESS",
        data: {
          merchantTransactionId: "int_42_abcd",
          transactionId: "T2401",
          amount: 49900,
          state: "COMPLETED",
          paymentInstrument: { type: "UPI" },
        },
      }),
    );
    expect(ev.eventType).toBe("payment.captured");
    expect(ev.gatewayOrderId).toBe("int_42_abcd");
    expect(ev.gatewayTxnId).toBe("T2401");
    expect(ev.amount).toBe(49900);
    expect(ev.method).toBe("UPI");
  });

  it("normalizes PAYMENT_ERROR -> payment.failed and lifts the message", () => {
    const ev = phonepeAdapter.parseWebhookEvent(
      envelope({
        success: false,
        code: "PAYMENT_ERROR",
        message: "Insufficient funds",
        data: { merchantTransactionId: "int_43" },
      }),
    );
    expect(ev.eventType).toBe("payment.failed");
    expect(ev.failureReason).toBe("Insufficient funds");
  });

  it("normalizes PAYMENT_DECLINED -> payment.failed", () => {
    const ev = phonepeAdapter.parseWebhookEvent(
      envelope({ code: "PAYMENT_DECLINED", data: { merchantTransactionId: "int_44" } }),
    );
    expect(ev.eventType).toBe("payment.failed");
  });

  it("normalizes REFUND_SUCCESS -> refund.processed and links order via originalTransactionId", () => {
    const ev = phonepeAdapter.parseWebhookEvent(
      envelope({
        success: true,
        code: "REFUND_SUCCESS",
        data: {
          merchantTransactionId: "rfd_42_aaa",      // refund's merchant id
          originalTransactionId: "int_42_abcd",      // original payment merchant id
          transactionId: "TR99",
          amount: 10000,
          state: "COMPLETED",
        },
      }),
    );
    expect(ev.eventType).toBe("refund.processed");
    expect(ev.gatewayRefundId).toBe("rfd_42_aaa");
    expect(ev.gatewayOrderId).toBe("int_42_abcd");
    expect(ev.gatewayTxnId).toBe("TR99");
    expect(ev.amount).toBe(10000);
  });

  it("normalizes REFUND_FAILED -> refund.failed and surfaces failure reason", () => {
    const ev = phonepeAdapter.parseWebhookEvent(
      envelope({
        success: false,
        code: "REFUND_FAILED",
        message: "Refund window expired",
        data: { merchantTransactionId: "rfd_42_bbb", originalTransactionId: "int_42_abcd" },
      }),
    );
    expect(ev.eventType).toBe("refund.failed");
    expect(ev.failureReason).toBe("Refund window expired");
    expect(ev.gatewayRefundId).toBe("rfd_42_bbb");
  });

  it("emits a stable, dedup-friendly eventId per (transactionId, code)", () => {
    const a = phonepeAdapter.parseWebhookEvent(
      envelope({
        code: "PAYMENT_SUCCESS",
        data: { merchantTransactionId: "int_x", transactionId: "T_STABLE" },
      }),
    );
    const b = phonepeAdapter.parseWebhookEvent(
      envelope({
        code: "PAYMENT_SUCCESS",
        data: { merchantTransactionId: "int_x", transactionId: "T_STABLE" },
      }),
    );
    expect(a.eventId).toBe(b.eventId);
  });

  it("preserves unknown PhonePe codes as phonepe.<code> pass-through (no crash)", () => {
    const ev = phonepeAdapter.parseWebhookEvent(
      envelope({ code: "PAYMENT_PENDING", data: { merchantTransactionId: "int_p" } }),
    );
    expect(ev.eventType).toBe("phonepe.payment_pending");
  });
});

describe("phonepeAdapter — saltIndex resolution", () => {
  it("derives PHONEPE_SALT_INDEX_<SUFFIX> from a per-branch secretRef", () => {
    process.env.PHONEPE_SALT_INDEX_NORTH_WING = "3";
    try {
      expect(phonepeT.resolveSaltIndex("PHONEPE_SALT_KEY_NORTH_WING")).toBe("3");
    } finally {
      delete process.env.PHONEPE_SALT_INDEX_NORTH_WING;
    }
  });

  it("falls back to PHONEPE_SALT_INDEX when the branch-specific var is missing", () => {
    process.env.PHONEPE_SALT_INDEX = "7";
    try {
      expect(phonepeT.resolveSaltIndex("PHONEPE_SALT_KEY_OTHER")).toBe("7");
    } finally {
      process.env.PHONEPE_SALT_INDEX = SALT_INDEX;
    }
  });

  it("defaults to '1' when nothing is configured", () => {
    delete process.env.PHONEPE_SALT_INDEX;
    expect(phonepeT.resolveSaltIndex(undefined)).toBe("1");
  });

  it("verifyWebhookSignature uses the per-row PHONEPE_SALT_INDEX_<SUFFIX> via creds.secretRef", () => {
    // A branch-specific PhonePe row should resolve its salt index from the
    // sibling env var (PHONEPE_SALT_INDEX_NORTH_WING here), NOT from the
    // global PHONEPE_SALT_INDEX. We confirm by signing the X-VERIFY with
    // index "3" and verifying the adapter accepts it ONLY when the
    // per-branch env var is present.
    process.env.PHONEPE_SALT_INDEX_NORTH_WING = "3";
    try {
      const branchCreds: GatewayCredentials = {
        ...creds,
        secretRef: "PHONEPE_SALT_KEY_NORTH_WING",
      };
      const inner = {
        success: true,
        code: "PAYMENT_SUCCESS",
        data: { merchantTransactionId: "int_branch", transactionId: "T_BRANCH" },
      };
      const { rawBody, xVerify } = signedPhonePeCallback(inner, { saltIndex: "3" });
      expect(
        phonepeAdapter.verifyWebhookSignature({
          rawBody,
          headers: { "x-verify": xVerify },
          creds: branchCreds,
        }),
      ).toBe(true);

      // Same payload signed with the global index "1" must be rejected for
      // this branch row, because its configured index is "3".
      const wrongIdx = signedPhonePeCallback(inner, { saltIndex: "1" });
      expect(
        phonepeAdapter.verifyWebhookSignature({
          rawBody: wrongIdx.rawBody,
          headers: { "x-verify": wrongIdx.xVerify },
          creds: branchCreds,
        }),
      ).toBe(false);
    } finally {
      delete process.env.PHONEPE_SALT_INDEX_NORTH_WING;
    }
  });
});

describe("phonepeAdapter — refund preconditions", () => {
  it("refuses to refund when the intent has no recorded gatewayOrderId", async () => {
    await expect(
      phonepeAdapter.refund(
        {
          intent: {
            id: 1,
            patientId: null,
            metadata: null,
            gatewayOrderId: null,
            amount: "1000",
          } as unknown as Parameters<typeof phonepeAdapter.refund>[0]["intent"],
        },
        creds,
      ),
    ).rejects.toThrow(/merchantTransactionId/);
  });
});

describe("phonepeAdapter.reconcileOrder", () => {
  it("returns 'unknown' without calling the gateway when intent has no gatewayOrderId", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const out = await phonepeAdapter.reconcileOrder!(
      { intent: fakeIntent({ gatewayOrderId: null as unknown as string }) },
      creds,
    );
    expect(out.status).toBe("unknown");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("normalises PAYMENT_SUCCESS to 'succeeded' with txn id and amount", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            success: true,
            code: "PAYMENT_SUCCESS",
            data: {
              merchantTransactionId: "MERCHANT_TXN_001",
              transactionId: "T2401010000000001",
              amount: 49900,
              state: "COMPLETED",
              paymentInstrument: { type: "UPI" },
            },
          }),
          { status: 200 },
        ),
      ),
    );
    const out = await phonepeAdapter.reconcileOrder!({ intent: fakeIntent() }, creds);
    expect(out.status).toBe("succeeded");
    expect(out.gatewayTxnId).toBe("T2401010000000001");
    expect(out.amount).toBe(49900);
    expect(out.method).toBe("UPI");
  });

  it("normalises PAYMENT_PENDING to 'pending' (no state change applied)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            success: true,
            code: "PAYMENT_PENDING",
            data: { merchantTransactionId: "MERCHANT_TXN_001" },
          }),
          { status: 200 },
        ),
      ),
    );
    const out = await phonepeAdapter.reconcileOrder!({ intent: fakeIntent() }, creds);
    expect(out.status).toBe("pending");
  });

  it("normalises PAYMENT_ERROR to 'failed' and surfaces message as failureReason", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            success: false,
            code: "PAYMENT_ERROR",
            message: "Bank declined",
            data: { merchantTransactionId: "MERCHANT_TXN_001" },
          }),
          { status: 200 },
        ),
      ),
    );
    const out = await phonepeAdapter.reconcileOrder!({ intent: fakeIntent() }, creds);
    expect(out.status).toBe("failed");
    expect(out.failureReason).toBe("Bank declined");
  });

  it("returns 'unknown' for TRANSACTION_NOT_FOUND so caller doesn't flip the intent", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({ success: false, code: "TRANSACTION_NOT_FOUND", data: {} }),
          { status: 200 },
        ),
      ),
    );
    const out = await phonepeAdapter.reconcileOrder!({ intent: fakeIntent() }, creds);
    expect(out.status).toBe("unknown");
  });

  it("throws on 401 so the caller records a credential failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({ code: "BAD_REQUEST", message: "X-VERIFY header is invalid" }),
          { status: 401 },
        ),
      ),
    );
    await expect(
      phonepeAdapter.reconcileOrder!({ intent: fakeIntent() }, creds),
    ).rejects.toThrow(/rejected credentials|401/i);
  });
});
