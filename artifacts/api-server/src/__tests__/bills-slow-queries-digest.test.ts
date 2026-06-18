import { describe, it, expect, afterEach } from "vitest";
import {
  loadDigestSettings,
  renderBillsSlowQueryDigest,
  type OrgSlowQueryData,
} from "../services/bills-slow-queries-digest";
import type { SlowBillsCombo } from "../services/public-api/bills-slow-queries";

/**
 * Unit-level coverage for the pure helpers in
 * `bills-slow-queries-digest`. The end-to-end DB-backed flow (recipient
 * resolution, log writes, scheduler dueness) is intentionally out of
 * scope here — this file stays dependency-free so it runs without a
 * database. Mirrors `webhook-filter-rescue-digest.test.ts`.
 */

const org = { id: 42, name: "Acme Hospital" };
const windowFrom = new Date("2026-04-20T00:00:00.000Z");
const windowTo = new Date("2026-04-27T00:00:00.000Z");

function combo(overrides: Partial<SlowBillsCombo> = {}): SlowBillsCombo {
  return {
    filterShape: {
      dateField: "(default)",
      cancelled: false,
      category: "none",
      from: "set",
      to: "set",
    },
    callCount: 8,
    avgMs: 120,
    p95Ms: 240,
    maxMs: 410,
    totalMs: 960,
    seqScanCount: 3,
    worstPlanSummary: "Seq Scan on patient_bills",
    lastSeenAt: "2026-04-26T18:30:00.000Z",
    ...overrides,
  };
}

function makeData(overrides: Partial<OrgSlowQueryData> = {}): OrgSlowQueryData {
  return {
    windowDays: 7,
    totals: { calls: 12, dbTimeMs: 1480, seqScanCalls: 4 },
    combos: [
      combo(),
      combo({
        filterShape: {
          dateField: "created_at",
          cancelled: true,
          category: "set",
          from: "none",
          to: "none",
        },
        callCount: 4,
        avgMs: 90,
        p95Ms: 150,
        maxMs: 200,
        totalMs: 360,
        seqScanCount: 1,
        worstPlanSummary: null,
        lastSeenAt: "2026-04-25T09:15:00.000Z",
      }),
    ],
    ...overrides,
  };
}

describe("renderBillsSlowQueryDigest", () => {
  it("includes the totals, the top combos, and the deep link", () => {
    const r = renderBillsSlowQueryDigest(org, makeData(), windowFrom, windowTo);
    expect(r.subject).toContain("Acme Hospital");
    expect(r.subject).toContain("12 slow /v1/bills calls this week");
    expect(r.text).toContain("Slow calls:     12");
    expect(r.text).toContain("Total DB time:  1480ms");
    expect(r.text).toContain("Seq-scan calls: 4");
    expect(r.text).toContain("1. ");
    expect(r.text).toContain("2. ");
    expect(r.text).toContain("/admin/webhooks");
    expect(r.html).toContain("/admin/webhooks");
    expect(r.html).toContain("Acme Hospital");
  });

  it("renders categorical filter flags only — never literal date bounds or category values", () => {
    const r = renderBillsSlowQueryDigest(
      org,
      makeData({
        combos: [
          combo({
            filterShape: {
              dateField: "created_at",
              cancelled: true,
              category: "set",
              from: "set",
              to: "set",
            },
          }),
        ],
      }),
      windowFrom,
      windowTo,
    );
    // Flags are present
    expect(r.text).toContain("cancelled=true");
    expect(r.text).toContain("category=set");
    // No raw ISO date / time substrings leak from the combo block.
    const bodyWithoutLink = r.text
      .split("\n")
      .filter((line) => !line.includes("Open the Slow /v1/bills calls panel"))
      .filter((line) => !line.includes("Window:"))
      .filter((line) => !line.includes("Last hit:"))
      .join("\n")
      .toLowerCase();
    expect(bodyWithoutLink).not.toContain("https://");
    expect(bodyWithoutLink).not.toContain("t00:00:00");
  });

  it("produces an HTML body that escapes any string we render", () => {
    const r = renderBillsSlowQueryDigest(
      { id: 1, name: "<script>alert('x')</script>" },
      makeData({
        combos: [combo({ worstPlanSummary: "<script>alert('y')</script>" })],
      }),
      windowFrom,
      windowTo,
    );
    expect(r.html).not.toContain("<script>alert('x')</script>");
    expect(r.html).not.toContain("<script>alert('y')</script>");
    expect(r.html).toContain("&lt;script&gt;");
  });

  it("renders gracefully when grouping returned no combos", () => {
    const r = renderBillsSlowQueryDigest(
      org,
      makeData({
        totals: { calls: 1, dbTimeMs: 130, seqScanCalls: 0 },
        combos: [],
      }),
      windowFrom,
      windowTo,
    );
    expect(r.text).toContain("(no top combos");
    expect(r.html).toContain("(no top combos");
  });

  it("singularises the subject line for a single slow call", () => {
    const r = renderBillsSlowQueryDigest(
      org,
      makeData({
        totals: { calls: 1, dbTimeMs: 130, seqScanCalls: 0 },
        combos: [combo({ callCount: 1, totalMs: 130 })],
      }),
      windowFrom,
      windowTo,
    );
    expect(r.subject).toContain("1 slow /v1/bills call this week");
    expect(r.subject).not.toContain("calls this week");
  });
});

describe("loadDigestSettings", () => {
  const saved = {
    BILLS_SLOW_QUERY_DIGEST_ENABLED:
      process.env["BILLS_SLOW_QUERY_DIGEST_ENABLED"],
    BILLS_SLOW_QUERY_DIGEST_DAY: process.env["BILLS_SLOW_QUERY_DIGEST_DAY"],
    BILLS_SLOW_QUERY_DIGEST_HOUR_UTC:
      process.env["BILLS_SLOW_QUERY_DIGEST_HOUR_UTC"],
    BILLS_SLOW_QUERY_DIGEST_MINUTE:
      process.env["BILLS_SLOW_QUERY_DIGEST_MINUTE"],
    BILLS_SLOW_QUERY_DIGEST_TZ: process.env["BILLS_SLOW_QUERY_DIGEST_TZ"],
  };
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("defaults to enabled, weekly, Mon 08:00 UTC", () => {
    delete process.env["BILLS_SLOW_QUERY_DIGEST_ENABLED"];
    delete process.env["BILLS_SLOW_QUERY_DIGEST_DAY"];
    delete process.env["BILLS_SLOW_QUERY_DIGEST_HOUR_UTC"];
    delete process.env["BILLS_SLOW_QUERY_DIGEST_MINUTE"];
    delete process.env["BILLS_SLOW_QUERY_DIGEST_TZ"];
    const s = loadDigestSettings();
    expect(s.enabled).toBe(true);
    expect(s.frequency).toBe("weekly");
    expect(s.dayOfWeek).toBe(1);
    expect(s.hourOfDay).toBe(8);
    expect(s.minuteOfHour).toBe(0);
    expect(s.timezone).toBe("UTC");
  });

  it("honours the env-var opt-out — the operator-facing way to disable the digest", () => {
    process.env["BILLS_SLOW_QUERY_DIGEST_ENABLED"] = "false";
    expect(loadDigestSettings().enabled).toBe(false);
  });

  it("clamps numeric env vars to safe ranges", () => {
    process.env["BILLS_SLOW_QUERY_DIGEST_DAY"] = "99";
    process.env["BILLS_SLOW_QUERY_DIGEST_HOUR_UTC"] = "-3";
    process.env["BILLS_SLOW_QUERY_DIGEST_MINUTE"] = "abc";
    const s = loadDigestSettings();
    expect(s.dayOfWeek).toBe(1);
    expect(s.hourOfDay).toBe(8);
    expect(s.minuteOfHour).toBe(0);
  });

  it("falls back to UTC when given an unknown timezone", () => {
    process.env["BILLS_SLOW_QUERY_DIGEST_TZ"] = "Mars/Olympus_Mons";
    expect(loadDigestSettings().timezone).toBe("UTC");
  });
});

describe("admin resend body schema", () => {
  it("accepts a positive integer orgId with a non-empty periodId", async () => {
    const { billsSlowQueryDigestResendBodySchema } = await import(
      "../routes/admin"
    );
    const r = billsSlowQueryDigestResendBodySchema.safeParse({
      orgId: 42,
      periodId: "W-2026-W17",
    });
    expect(r.success).toBe(true);
  });

  it("rejects a missing orgId or periodId", async () => {
    const { billsSlowQueryDigestResendBodySchema } = await import(
      "../routes/admin"
    );
    expect(
      billsSlowQueryDigestResendBodySchema.safeParse({ periodId: "W-2026-W17" })
        .success,
    ).toBe(false);
    expect(
      billsSlowQueryDigestResendBodySchema.safeParse({ orgId: 42 }).success,
    ).toBe(false);
    expect(billsSlowQueryDigestResendBodySchema.safeParse({}).success).toBe(
      false,
    );
  });

  it("rejects a non-positive or non-integer orgId", async () => {
    const { billsSlowQueryDigestResendBodySchema } = await import(
      "../routes/admin"
    );
    for (const orgId of [0, -1, 1.5]) {
      const r = billsSlowQueryDigestResendBodySchema.safeParse({
        orgId,
        periodId: "W-2026-W17",
      });
      expect(r.success).toBe(false);
    }
  });

  it("rejects an empty or oversized periodId", async () => {
    const { billsSlowQueryDigestResendBodySchema } = await import(
      "../routes/admin"
    );
    expect(
      billsSlowQueryDigestResendBodySchema.safeParse({ orgId: 1, periodId: "" })
        .success,
    ).toBe(false);
    expect(
      billsSlowQueryDigestResendBodySchema.safeParse({
        orgId: 1,
        periodId: "x".repeat(129),
      }).success,
    ).toBe(false);
  });

  it("rejects unknown body fields (strict schema)", async () => {
    const { billsSlowQueryDigestResendBodySchema } = await import(
      "../routes/admin"
    );
    const r = billsSlowQueryDigestResendBodySchema.safeParse({
      orgId: 42,
      periodId: "W-2026-W17",
      somethingMadeUp: true,
    });
    expect(r.success).toBe(false);
  });
});

describe("runBillsSlowQueryDigestForOrg export", () => {
  it("is exported as a function", async () => {
    const mod = await import("../services/bills-slow-queries-digest");
    expect(typeof mod.runBillsSlowQueryDigestForOrg).toBe("function");
  });
});

describe("digest top-combo limit", () => {
  it("matches the documented top 5 combos", async () => {
    const mod = await import("../services/bills-slow-queries-digest");
    const src = await import("node:fs").then((fs) =>
      fs.promises.readFile(
        new URL(
          "../services/bills-slow-queries-digest.ts",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    expect(src).toMatch(/const TOP_LIMIT = 5;/);
    expect(typeof mod.collectOrgSlowQueryData).toBe("function");
  });
});
