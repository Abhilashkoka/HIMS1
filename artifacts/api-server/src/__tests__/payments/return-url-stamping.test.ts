import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { __testing } from "../../services/payments/service";

const { stampIntentIdIntoReturnUrls, resolvePublicOrigin, buildBackendWebhookUrl } = __testing;

/**
 * Task #860 (post-review fix): the helper that prepares per-intent
 * metadata before the gateway adapter call has two jobs:
 *
 *   1. Stamp the intent id into the *browser-return* URLs (PayU surl/furl,
 *      PhonePe redirectUrl) so the patient lands back on the right intent.
 *   2. Override `callbackUrl` for PhonePe with the canonical backend
 *      webhook endpoint — never a frontend URL — and strip it for other
 *      gateways. This was the bug the original cut had: client metadata
 *      could point PhonePe's S2S callback at a frontend route, silently
 *      breaking webhook ingestion.
 */

const ORIG_ENV = { ...process.env };

beforeEach(() => {
  process.env.PUBLIC_BASE_URL = "https://api.hospital.test";
});

afterEach(() => {
  process.env = { ...ORIG_ENV };
});

describe("stampIntentIdIntoReturnUrls", () => {
  it("appends ?intent= to PayU surl/furl and to PhonePe redirectUrl", () => {
    const out = stampIntentIdIntoReturnUrls(
      {
        successUrl: "https://app.hospital.test/payments/return/success",
        failureUrl: "https://app.hospital.test/payments/return/failure",
        redirectUrl: "https://app.hospital.test/payments/return/success",
      },
      777,
      "payu",
    );
    expect(out.successUrl).toBe(
      "https://app.hospital.test/payments/return/success?intent=777",
    );
    expect(out.failureUrl).toBe(
      "https://app.hospital.test/payments/return/failure?intent=777",
    );
    expect(out.redirectUrl).toBe(
      "https://app.hospital.test/payments/return/success?intent=777",
    );
    expect(out.intentId).toBe(777);
  });

  it("preserves an explicit ?intent= the caller already pinned (test fixtures)", () => {
    const out = stampIntentIdIntoReturnUrls(
      { successUrl: "https://x/payments/return/success?intent=5" },
      999,
    );
    expect(out.successUrl).toBe("https://x/payments/return/success?intent=5");
  });

  it("PhonePe: ALWAYS overrides callbackUrl with the backend webhook URL", () => {
    // Even if the client tried to set a frontend callback (the original
    // bug), the server replaces it. This is the regression guard.
    const out = stampIntentIdIntoReturnUrls(
      {
        redirectUrl: "https://app.hospital.test/payments/return/success",
        callbackUrl: "https://app.hospital.test/payments/return/success", // wrong!
      },
      42,
      "phonepe",
    );
    expect(out.callbackUrl).toBe(
      "https://api.hospital.test/api/payments/webhooks/phonepe",
    );
    // The server-to-server callback must NOT carry an intent id — PhonePe
    // posts the same endpoint for every transaction and resolves the
    // intent from the body's merchantTransactionId.
    expect(String(out.callbackUrl)).not.toContain("intent=");
  });

  it("PhonePe: synthesises callbackUrl when client didn't set one (defence in depth)", () => {
    const out = stampIntentIdIntoReturnUrls(
      { redirectUrl: "https://app.hospital.test/payments/return/success" },
      42,
      "phonepe",
    );
    expect(out.callbackUrl).toBe(
      "https://api.hospital.test/api/payments/webhooks/phonepe",
    );
  });

  it("non-PhonePe gateways: strips any client-supplied callbackUrl", () => {
    const out = stampIntentIdIntoReturnUrls(
      {
        successUrl: "https://app.hospital.test/payments/return/success",
        callbackUrl: "https://malicious.example/steal", // shouldn't survive
      },
      1,
      "payu",
    );
    expect(out.callbackUrl).toBeUndefined();
  });

  it("never throws on missing/empty/malformed URLs — gateway will reject those itself", () => {
    expect(() =>
      stampIntentIdIntoReturnUrls(
        { successUrl: "", failureUrl: "/relative/only", redirectUrl: undefined as unknown as string },
        1,
      ),
    ).not.toThrow();
  });

  it("handles undefined metadata", () => {
    const out = stampIntentIdIntoReturnUrls(undefined, 7, "payu");
    expect(out).toEqual({ intentId: 7 });
  });
});

describe("resolvePublicOrigin", () => {
  it("uses PUBLIC_BASE_URL when explicitly set, stripping a trailing slash", () => {
    process.env.PUBLIC_BASE_URL = "https://prod.example/";
    expect(resolvePublicOrigin()).toBe("https://prod.example");
  });

  it("falls back to REPLIT_DOMAINS (first entry) when no explicit override", () => {
    delete process.env.PUBLIC_BASE_URL;
    process.env.REPLIT_DOMAINS = "abc-123.worf.replit.dev,other.replit.dev";
    expect(resolvePublicOrigin()).toBe("https://abc-123.worf.replit.dev");
  });

  it("last-resort fallback to localhost for dev/test", () => {
    delete process.env.PUBLIC_BASE_URL;
    delete process.env.REPLIT_DOMAINS;
    process.env.PORT = "9090";
    expect(resolvePublicOrigin()).toBe("http://localhost:9090");
  });
});

describe("buildBackendWebhookUrl", () => {
  it("composes a fully-qualified URL anchored at the API server origin", () => {
    process.env.PUBLIC_BASE_URL = "https://api.hospital.test";
    expect(buildBackendWebhookUrl("phonepe")).toBe(
      "https://api.hospital.test/api/payments/webhooks/phonepe",
    );
    expect(buildBackendWebhookUrl("payu")).toBe(
      "https://api.hospital.test/api/payments/webhooks/payu",
    );
  });
});
