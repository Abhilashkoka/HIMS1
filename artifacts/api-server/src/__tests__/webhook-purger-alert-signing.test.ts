import { describe, it, expect, vi, afterEach } from "vitest";
import { createHmac, timingSafeEqual } from "crypto";
import {
  postPurgerAlertWebhook,
  type PurgerAlertWebhookPayload,
} from "../services/webhook-purger-alert";

const PAYLOAD: PurgerAlertWebhookPayload = {
  purger: "delivery_body",
  purgerLabel: "Delivery-body purger",
  kind: "stall",
  status: "alerting",
  message: "test",
  since: "2026-05-08T00:00:00Z",
  dashboardUrl: "https://example.com/admin/webhooks",
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("postPurgerAlertWebhook (Task #1288 — HMAC signing)", () => {
  it("omits signature headers when no secret is provided (back-compat)", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("", { status: 200 }));
    const r = await postPurgerAlertWebhook("https://example.com/hook", PAYLOAD);
    expect(r.ok).toBe(true);
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    const headers = init.headers as Record<string, string>;
    expect(headers["X-HIMS-Signature"]).toBeUndefined();
    expect(headers["X-HIMS-Timestamp"]).toBeUndefined();
  });

  it("emits X-HIMS-Signature and X-HIMS-Timestamp signed over `<ts>.<body>`", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("", { status: 200 }));
    const secret = "whsec_test_secret_value";
    const r = await postPurgerAlertWebhook(
      "https://example.com/hook",
      PAYLOAD,
      secret,
    );
    expect(r.ok).toBe(true);
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    const headers = init.headers as Record<string, string>;
    const ts = headers["X-HIMS-Timestamp"];
    const sig = headers["X-HIMS-Signature"];
    expect(ts).toMatch(/^\d+$/);
    expect(sig).toMatch(/^t=\d+,v1=[0-9a-f]+$/);

    const parts = Object.fromEntries(
      sig.split(",").map((p) => p.split("=") as [string, string]),
    );
    expect(parts.t).toBe(ts);

    const body = init.body as string;
    const expected = createHmac("sha256", secret)
      .update(`${ts}.${body}`)
      .digest("hex");
    const a = Buffer.from(parts.v1, "hex");
    const b = Buffer.from(expected, "hex");
    expect(a.length).toBe(b.length);
    expect(timingSafeEqual(a, b)).toBe(true);
  });

  it("uses a recent unix-seconds timestamp", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("", { status: 200 }),
    );
    const before = Math.floor(Date.now() / 1000);
    await postPurgerAlertWebhook("https://example.com/hook", PAYLOAD, "s");
    const after = Math.floor(Date.now() / 1000);
    const init = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock
      .calls[0][1] as RequestInit;
    const headers = init.headers as Record<string, string>;
    const ts = Number(headers["X-HIMS-Timestamp"]);
    expect(ts).toBeGreaterThanOrEqual(before);
    expect(ts).toBeLessThanOrEqual(after);
  });
});
