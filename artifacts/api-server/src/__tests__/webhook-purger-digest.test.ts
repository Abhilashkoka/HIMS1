import { describe, it, expect, afterEach } from "vitest";
import {
  buildWebhooksPageUrl,
  renderPurgerDigest,
  type PurgerActivity,
} from "../services/webhook-purger-digest";

/**
 * Unit-level coverage for the pure helpers in `webhook-purger-digest`.
 * The full DB-backed flow (settings persistence, sending, log writes) is
 * covered by the integration test next to this one — this file stays
 * dependency-free so it runs without a database.
 */

function makeActivity(overrides: Partial<PurgerActivity> = {}): PurgerActivity {
  const base: PurgerActivity = {
    windowFrom: "2026-04-24T00:00:00.000Z",
    windowTo: "2026-04-25T00:00:00.000Z",
    deliveryBody: {
      ticks: 24,
      cleared: 1234,
      avgDurationMs: 87,
      failures: 0,
      nearCap: 0,
      lastRanAt: "2026-04-24T23:30:00.000Z",
      batchCap: 1000,
    },
    sharedViewEvents: {
      ticks: 1,
      cleared: 42,
      avgDurationMs: 12,
      failures: 0,
      nearCap: 0,
      lastRanAt: "2026-04-24T22:00:00.000Z",
      batchCap: 0,
    },
  };
  return { ...base, ...overrides };
}

describe("renderPurgerDigest", () => {
  it("includes both purger sections, totals and the deep link", () => {
    const a = makeActivity();
    const r = renderPurgerDigest(a);
    // Total cleared = 1234 + 42 = 1276
    expect(r.subject).toContain("1276");
    expect(r.subject.toLowerCase()).toContain("purger");
    expect(r.text).toContain("Delivery-body purger");
    expect(r.text).toContain("Shared-view-events purger");
    expect(r.text).toContain("Rows cleared:         1234");
    expect(r.text).toContain("Rows cleared:         42");
    // Default deep-link target points at the Webhooks page.
    expect(r.text).toContain("/admin/webhooks");
    expect(r.html).toContain("/admin/webhooks");
  });

  it("flags failures in the subject when any tick failed", () => {
    const a = makeActivity({
      deliveryBody: {
        ...makeActivity().deliveryBody,
        failures: 2,
      },
    });
    const r = renderPurgerDigest(a);
    expect(r.subject).toContain("failures detected");
  });

  it("flags near-cap stalls in the subject when none failed but ticks hit the batch cap", () => {
    const a = makeActivity({
      deliveryBody: {
        ...makeActivity().deliveryBody,
        nearCap: 3,
      },
    });
    const r = renderPurgerDigest(a);
    expect(r.subject).toContain("near-cap stalls");
    expect(r.subject).not.toContain("failures detected");
  });

  it("renders gracefully when there were no ticks in the window", () => {
    const a = makeActivity({
      deliveryBody: {
        ticks: 0,
        cleared: 0,
        avgDurationMs: 0,
        failures: 0,
        nearCap: 0,
        lastRanAt: null,
        batchCap: 1000,
      },
      sharedViewEvents: {
        ticks: 0,
        cleared: 0,
        avgDurationMs: 0,
        failures: 0,
        nearCap: 0,
        lastRanAt: null,
        batchCap: 0,
      },
    });
    const r = renderPurgerDigest(a);
    expect(r.subject).toContain("0 rows cleared");
    expect(r.text).toContain("(no ticks in window)");
  });

  it("escapes potentially dangerous strings in the HTML body", () => {
    const a = makeActivity({
      deliveryBody: {
        ...makeActivity().deliveryBody,
        lastRanAt: "<script>alert('x')</script>",
      },
    });
    const r = renderPurgerDigest(a);
    expect(r.html).not.toContain("<script>alert('x')</script>");
    expect(r.html).toContain("&lt;script&gt;");
  });
});

describe("buildWebhooksPageUrl", () => {
  // Snapshot + restore the env vars the helper reads so test ordering
  // doesn't leak state into the rest of the suite.
  const saved = {
    WEBHOOKS_PAGE_URL: process.env["WEBHOOKS_PAGE_URL"],
    PUBLIC_BASE_URL: process.env["PUBLIC_BASE_URL"],
    REPLIT_DEV_DOMAIN: process.env["REPLIT_DEV_DOMAIN"],
  };
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("prefers an explicit WEBHOOKS_PAGE_URL override", () => {
    process.env["WEBHOOKS_PAGE_URL"] = "https://hospital.example/admin/webhooks?tab=purger";
    process.env["PUBLIC_BASE_URL"] = "https://other.example";
    expect(buildWebhooksPageUrl()).toBe(
      "https://hospital.example/admin/webhooks?tab=purger",
    );
  });

  it("falls back to PUBLIC_BASE_URL + path", () => {
    delete process.env["WEBHOOKS_PAGE_URL"];
    process.env["PUBLIC_BASE_URL"] = "https://hims.example/";
    delete process.env["REPLIT_DEV_DOMAIN"];
    expect(buildWebhooksPageUrl()).toBe("https://hims.example/admin/webhooks");
  });

  it("falls back to REPLIT_DEV_DOMAIN when no PUBLIC_BASE_URL is set", () => {
    delete process.env["WEBHOOKS_PAGE_URL"];
    delete process.env["PUBLIC_BASE_URL"];
    process.env["REPLIT_DEV_DOMAIN"] = "abc.repl.co";
    expect(buildWebhooksPageUrl()).toBe("https://abc.repl.co/admin/webhooks");
  });

  it("returns a bare path only as a last resort", () => {
    delete process.env["WEBHOOKS_PAGE_URL"];
    delete process.env["PUBLIC_BASE_URL"];
    delete process.env["REPLIT_DEV_DOMAIN"];
    expect(buildWebhooksPageUrl()).toBe("/admin/webhooks");
  });
});
