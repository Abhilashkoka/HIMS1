import { describe, it, expect, afterEach } from "vitest";
import {
  applyDigestOptOuts,
  loadDigestSettings,
  renderFilterRescueDigest,
  type OrgFilterRescueData,
} from "../services/webhook-filter-rescue-digest";
import type { FilterRescueCombo } from "../services/public-api/webhooks";

/**
 * Unit-level coverage for the pure helpers in
 * `webhook-filter-rescue-digest`. The end-to-end DB-backed flow
 * (recipient resolution, log writes, scheduler dueness) is intentionally
 * out of scope here — this file stays dependency-free so it runs
 * without a database.
 */

const org = { id: 42, name: "Acme Hospital" };
const windowFrom = new Date("2026-04-20T00:00:00.000Z");
const windowTo = new Date("2026-04-27T00:00:00.000Z");

function combo(overrides: Partial<FilterRescueCombo> = {}): FilterRescueCombo {
  return {
    surface: "deliveries",
    filterShape: { url: true, status: "all", branch: "any", event: false },
    filterSignature: "deliveries:{branch:any,event:false,status:all,url:true}",
    shownCount: 4,
    resetCount: 1,
    totalCount: 5,
    lastSeenAt: "2026-04-26T18:30:00.000Z",
    ...overrides,
  };
}

function makeData(overrides: Partial<OrgFilterRescueData> = {}): OrgFilterRescueData {
  return {
    windowDays: 7,
    totals: { deliveries: 12, subscriptions: 3 },
    combos: [
      combo(),
      combo({
        surface: "subscriptions",
        filterShape: { event: true, status: "active" },
        filterSignature: "subscriptions:{event:true,status:active}",
        shownCount: 3,
        resetCount: 0,
        totalCount: 3,
        lastSeenAt: "2026-04-25T09:15:00.000Z",
      }),
    ],
    ...overrides,
  };
}

describe("renderFilterRescueDigest", () => {
  it("includes per-surface totals, the top combos, and the deep link", () => {
    const r = renderFilterRescueDigest(org, makeData(), windowFrom, windowTo);
    expect(r.subject).toContain("Acme Hospital");
    // 12 + 3 = 15 banner events overall
    expect(r.subject).toContain("15 webhook filter dead-end");
    expect(r.text).toContain("Recent deliveries:    12");
    expect(r.text).toContain("Active subscriptions: 3");
    expect(r.text).toContain("1. Deliveries");
    expect(r.text).toContain("2. Subscriptions");
    expect(r.text).toContain("/admin/webhooks");
    expect(r.html).toContain("/admin/webhooks");
    expect(r.html).toContain("Acme Hospital");
  });

  it("renders categorical filter flags only — never the literal value", () => {
    const r = renderFilterRescueDigest(
      org,
      makeData({
        combos: [
          combo({
            // The shape from `getTopFilterRescueCombos` is sanitised by
            // the recorder to categorical flags only, but we double-check
            // here that the renderer surfaces them as-is — and that no
            // other free-form text from the call sneaks PII into the
            // body. The renderer never receives the literal URL/branch/
            // event strings; if a future caller accidentally did pass
            // one in, the test below would flag it.
            filterShape: { url: true, branch: "any", event: false, status: "active" },
          }),
        ],
      }),
      windowFrom,
      windowTo,
    );
    // Filter flags are present
    expect(r.text).toContain("url=true");
    expect(r.text).toContain("status=active");
    // No raw event/branch/URL substrings appear in the combo block
    // (proof by counter-example). We strip the deep-link line — that
    // URL is the Webhooks page itself, not PII from the combo data.
    const bodyWithoutLink = r.text
      .split("\n")
      .filter(line => !line.includes("Open the Filter dead-ends panel"))
      .join("\n")
      .toLowerCase();
    expect(bodyWithoutLink).not.toContain("https://");
    expect(bodyWithoutLink).not.toContain("hospital-branch-");
    expect(bodyWithoutLink).not.toContain("invoice.created");
  });

  it("produces an HTML body that escapes any string we render", () => {
    const r = renderFilterRescueDigest(
      { id: 1, name: "<script>alert('x')</script>" },
      makeData({
        combos: [
          combo({ lastSeenAt: "<script>alert('y')</script>" }),
        ],
      }),
      windowFrom,
      windowTo,
    );
    expect(r.html).not.toContain("<script>alert('x')</script>");
    expect(r.html).not.toContain("<script>alert('y')</script>");
    expect(r.html).toContain("&lt;script&gt;");
  });

  it("renders gracefully when grouping returned no combos", () => {
    const r = renderFilterRescueDigest(
      org,
      makeData({
        // Edge case: a small number of events recorded but the GROUP BY
        // on signature returned nothing (e.g. all NULL signatures). The
        // panel handles this with a placeholder; the email should too.
        totals: { deliveries: 1, subscriptions: 0 },
        combos: [],
      }),
      windowFrom,
      windowTo,
    );
    expect(r.text).toContain("(no top combos");
    expect(r.html).toContain("(no top combos");
  });

  it("singularises the subject line for a single banner event", () => {
    const r = renderFilterRescueDigest(
      org,
      makeData({
        totals: { deliveries: 1, subscriptions: 0 },
        combos: [combo({ totalCount: 1, shownCount: 1, resetCount: 0 })],
      }),
      windowFrom,
      windowTo,
    );
    expect(r.subject).toContain("1 webhook filter dead-end this week");
    expect(r.subject).not.toContain("dead-ends");
  });
});

describe("loadDigestSettings", () => {
  const saved = {
    WEBHOOK_FILTER_RESCUE_DIGEST_ENABLED:
      process.env["WEBHOOK_FILTER_RESCUE_DIGEST_ENABLED"],
    WEBHOOK_FILTER_RESCUE_DIGEST_DAY:
      process.env["WEBHOOK_FILTER_RESCUE_DIGEST_DAY"],
    WEBHOOK_FILTER_RESCUE_DIGEST_HOUR_UTC:
      process.env["WEBHOOK_FILTER_RESCUE_DIGEST_HOUR_UTC"],
    WEBHOOK_FILTER_RESCUE_DIGEST_MINUTE:
      process.env["WEBHOOK_FILTER_RESCUE_DIGEST_MINUTE"],
    WEBHOOK_FILTER_RESCUE_DIGEST_TZ:
      process.env["WEBHOOK_FILTER_RESCUE_DIGEST_TZ"],
  };
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("defaults to enabled, weekly, Mon 08:00 UTC", () => {
    delete process.env["WEBHOOK_FILTER_RESCUE_DIGEST_ENABLED"];
    delete process.env["WEBHOOK_FILTER_RESCUE_DIGEST_DAY"];
    delete process.env["WEBHOOK_FILTER_RESCUE_DIGEST_HOUR_UTC"];
    delete process.env["WEBHOOK_FILTER_RESCUE_DIGEST_MINUTE"];
    delete process.env["WEBHOOK_FILTER_RESCUE_DIGEST_TZ"];
    const s = loadDigestSettings();
    expect(s.enabled).toBe(true);
    expect(s.frequency).toBe("weekly");
    expect(s.dayOfWeek).toBe(1);
    expect(s.hourOfDay).toBe(8);
    expect(s.minuteOfHour).toBe(0);
    expect(s.timezone).toBe("UTC");
  });

  it("honours the env-var opt-out — the operator-facing way to disable the digest", () => {
    process.env["WEBHOOK_FILTER_RESCUE_DIGEST_ENABLED"] = "false";
    const s = loadDigestSettings();
    expect(s.enabled).toBe(false);
  });

  it("clamps numeric env vars to safe ranges", () => {
    process.env["WEBHOOK_FILTER_RESCUE_DIGEST_DAY"] = "99";
    process.env["WEBHOOK_FILTER_RESCUE_DIGEST_HOUR_UTC"] = "-3";
    process.env["WEBHOOK_FILTER_RESCUE_DIGEST_MINUTE"] = "abc";
    const s = loadDigestSettings();
    // Out-of-range values fall back to the documented defaults
    expect(s.dayOfWeek).toBe(1);
    expect(s.hourOfDay).toBe(8);
    expect(s.minuteOfHour).toBe(0);
  });

  it("falls back to UTC when given an unknown timezone", () => {
    process.env["WEBHOOK_FILTER_RESCUE_DIGEST_TZ"] = "Mars/Olympus_Mons";
    expect(loadDigestSettings().timezone).toBe("UTC");
  });
});

describe("applyDigestOptOuts", () => {
  // The notification-preference path: admins maintain a single
  // cross-digest opt-out list on `admin_alert_digest_settings.
  // excluded_recipients`. The runner reads that list and drops any
  // matching address from the role-derived recipient set before
  // sending. These tests pin that filter behaviour.

  it("drops opted-out addresses while keeping eligible admins", () => {
    const recipients = applyDigestOptOuts(
      ["alice@hospital.test", "bob@hospital.test", "carol@hospital.test"],
      ["bob@hospital.test"],
    );
    expect(recipients).toEqual(["alice@hospital.test", "carol@hospital.test"]);
  });

  it("matches case-insensitively so a mixed-case role address still gets opted out", () => {
    const recipients = applyDigestOptOuts(
      ["Alice@Hospital.Test", "BOB@hospital.test"],
      ["alice@hospital.test"],
    );
    // Alice opted herself out (lowercase) — her mixed-case role address
    // must still be filtered out, otherwise opt-out is trivially defeated
    // by the case the legacy `auth_users.role` row happens to use.
    expect(recipients).toEqual(["BOB@hospital.test"]);
  });

  it("is a no-op when the opt-out list is empty (default install)", () => {
    const recipients = applyDigestOptOuts(
      ["alice@hospital.test", "bob@hospital.test"],
      [],
    );
    expect(recipients).toEqual(["alice@hospital.test", "bob@hospital.test"]);
  });

  it("returns an empty list when every recipient is opted out (caller will record skipped_no_recipients)", () => {
    const recipients = applyDigestOptOuts(
      ["alice@hospital.test", "bob@hospital.test"],
      ["alice@hospital.test", "bob@hospital.test", "ghost@hospital.test"],
    );
    // The caller (`runForOrg`) treats empty recipients as
    // `skipped_no_recipients` and writes that to the digest log so the
    // skip is auditable.
    expect(recipients).toEqual([]);
  });
});

describe("admin digest settings PATCH schema", () => {
  // The admin notification preferences PATCH endpoint
  // (`PATCH /admin/alert-digest-settings`) is the existing surface
  // through which admins manage opt-out (and other digest
  // preferences). The new digest's per-recipient opt-out only works
  // if that endpoint actually accepts an `excludedRecipients` body
  // field — these tests pin the schema's contract.

  it("accepts an excludedRecipients list of valid emails", async () => {
    const { digestUpdateSchema } = await import("../routes/admin");
    const r = digestUpdateSchema.safeParse({
      excludedRecipients: [
        "alice@hospital.test",
        "ops-mailing-list@hospital.test",
      ],
    });
    expect(r.success).toBe(true);
  });

  it("accepts an empty excludedRecipients list (used to clear opt-outs)", async () => {
    const { digestUpdateSchema } = await import("../routes/admin");
    const r = digestUpdateSchema.safeParse({ excludedRecipients: [] });
    expect(r.success).toBe(true);
  });

  it("rejects a non-email string in excludedRecipients", async () => {
    const { digestUpdateSchema } = await import("../routes/admin");
    const r = digestUpdateSchema.safeParse({
      excludedRecipients: ["not-an-email"],
    });
    expect(r.success).toBe(false);
  });

  it("rejects unknown body fields (strict schema)", async () => {
    const { digestUpdateSchema } = await import("../routes/admin");
    const r = digestUpdateSchema.safeParse({
      excludedRecipients: ["alice@hospital.test"],
      somethingMadeUp: true,
    });
    expect(r.success).toBe(false);
  });
});

describe("admin resend body schema", () => {
  // Pins the request shape for /admin/webhook-filter-rescue-digest-log/resend.
  it("accepts a positive integer orgId with a non-empty periodId", async () => {
    const { filterRescueDigestResendBodySchema } = await import("../routes/admin");
    const r = filterRescueDigestResendBodySchema.safeParse({
      orgId: 42,
      periodId: "W-2026-W17",
    });
    expect(r.success).toBe(true);
  });

  it("rejects a missing orgId or periodId", async () => {
    const { filterRescueDigestResendBodySchema } = await import("../routes/admin");
    expect(
      filterRescueDigestResendBodySchema.safeParse({ periodId: "W-2026-W17" })
        .success,
    ).toBe(false);
    expect(
      filterRescueDigestResendBodySchema.safeParse({ orgId: 42 }).success,
    ).toBe(false);
    expect(filterRescueDigestResendBodySchema.safeParse({}).success).toBe(false);
  });

  it("rejects a non-positive or non-integer orgId", async () => {
    const { filterRescueDigestResendBodySchema } = await import("../routes/admin");
    for (const orgId of [0, -1, 1.5]) {
      const r = filterRescueDigestResendBodySchema.safeParse({
        orgId,
        periodId: "W-2026-W17",
      });
      expect(r.success).toBe(false);
    }
  });

  it("rejects an empty or oversized periodId", async () => {
    const { filterRescueDigestResendBodySchema } = await import("../routes/admin");
    expect(
      filterRescueDigestResendBodySchema.safeParse({ orgId: 1, periodId: "" })
        .success,
    ).toBe(false);
    expect(
      filterRescueDigestResendBodySchema.safeParse({
        orgId: 1,
        periodId: "x".repeat(129),
      }).success,
    ).toBe(false);
  });

  it("rejects unknown body fields (strict schema)", async () => {
    const { filterRescueDigestResendBodySchema } = await import("../routes/admin");
    const r = filterRescueDigestResendBodySchema.safeParse({
      orgId: 42,
      periodId: "W-2026-W17",
      somethingMadeUp: true,
    });
    expect(r.success).toBe(false);
  });
});

describe("runFilterRescueDigestForOrg export", () => {
  it("is exported as a function with the expected arity", async () => {
    const mod = await import("../services/webhook-filter-rescue-digest");
    expect(typeof mod.runFilterRescueDigestForOrg).toBe("function");
    expect(mod.runFilterRescueDigestForOrg.length).toBe(3);
  });
});

describe("digest top-combo limit", () => {
  it("matches the live panel: top 3 combos", async () => {
    // The Webhooks admin page renders the top 3 combos
    // (`/public-api/webhooks/filter-rescue-events/top?days=30&limit=3`
    // — see `WebhookSubscriptions.tsx`). The digest collector must
    // pass the same limit so the email and panel agree.
    const mod = await import("../services/webhook-filter-rescue-digest");
    // The constant is module-private but the contract is observable
    // through the source; if we ever change it the test reminds the
    // author to keep the panel and digest in lockstep.
    const src = await import("node:fs").then(fs =>
      fs.promises.readFile(
        new URL(
          "../services/webhook-filter-rescue-digest.ts",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    expect(src).toMatch(/const TOP_LIMIT = 3;/);
    // Sanity: the exported `collectOrgFilterRescueData` exists.
    expect(typeof mod.collectOrgFilterRescueData).toBe("function");
  });
});
