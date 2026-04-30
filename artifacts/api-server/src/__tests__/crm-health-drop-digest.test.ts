/** Unit tests for the weekly health-drop digest renderer + ISO-week helper. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  isoWeekId,
  renderHealthDropDigest,
  type HealthDropUserDigestPayload,
} from "../services/crm/healthDropDigestService";

const basePayload: HealthDropUserDigestPayload = {
  userId: 42,
  email: "csm@example.com",
  fullName: "Asha Patel",
  orgId: 1,
  thresholdPts: 10,
  accounts: [
    {
      accountId: 7,
      accountName: "Acme Hospital",
      accountCode: "ACME-001",
      branchId: 3,
      compositeScore: 62,
      topMoverKey: "payment",
      topMoverLabel: "Payments",
      topMoverDelta: -22,
      computedAt: "2026-04-30T02:00:00.000Z",
    },
    {
      accountId: 11,
      accountName: "Bigco Care",
      accountCode: null,
      branchId: 3,
      compositeScore: 71,
      topMoverKey: "engagement",
      topMoverLabel: "Engagement",
      topMoverDelta: -15,
      computedAt: "2026-04-30T02:00:00.000Z",
    },
  ],
};

describe("renderHealthDropDigest", () => {
  // Pin both env vars so renderer URLs are deterministic regardless of
  // host (CI / Replit dev domain). Tests that exercise the env override
  // explicitly set CRM_HEALTH_DROP_DIGEST_URL inside their own try/finally.
  let prevDigestUrl: string | undefined;
  let prevReplitDomains: string | undefined;
  beforeEach(() => {
    prevDigestUrl = process.env["CRM_HEALTH_DROP_DIGEST_URL"];
    prevReplitDomains = process.env["REPLIT_DOMAINS"];
    delete process.env["CRM_HEALTH_DROP_DIGEST_URL"];
    delete process.env["REPLIT_DOMAINS"];
  });
  afterEach(() => {
    if (prevDigestUrl === undefined) delete process.env["CRM_HEALTH_DROP_DIGEST_URL"];
    else process.env["CRM_HEALTH_DROP_DIGEST_URL"] = prevDigestUrl;
    if (prevReplitDomains === undefined) delete process.env["REPLIT_DOMAINS"];
    else process.env["REPLIT_DOMAINS"] = prevReplitDomains;
  });

  it("subject mentions account count, threshold and pluralises correctly", () => {
    const r = renderHealthDropDigest(basePayload);
    expect(r.subject).toContain("HIMS");
    expect(r.subject).toContain("2 accounts");
    expect(r.subject).toContain("≥ 10 pts");

    const oneAccount = renderHealthDropDigest({
      ...basePayload,
      accounts: [basePayload.accounts[0]!],
    });
    expect(oneAccount.subject).toContain("1 account ");
    expect(oneAccount.subject).not.toContain("1 accounts");
  });

  it("greets the user by first name when available", () => {
    const r = renderHealthDropDigest(basePayload);
    expect(r.text.startsWith("Hi Asha,")).toBe(true);
    expect(r.html).toContain("Hi Asha,");
  });

  it("falls back to a generic greeting when full name is empty", () => {
    const r = renderHealthDropDigest({ ...basePayload, fullName: "" });
    expect(r.text.startsWith("Hi,")).toBe(true);
  });

  it("text body shows the same Payments -22 style top-mover line", () => {
    const r = renderHealthDropDigest(basePayload);
    expect(r.text).toContain("Acme Hospital (ACME-001): Payments -22 pts");
    expect(r.text).toContain("Bigco Care: Engagement -15 pts");
    expect(r.text).toContain("composite 62");
  });

  it("includes per-account deep links into /crm/customer-health", () => {
    const r = renderHealthDropDigest(basePayload);
    expect(r.text).toContain("/crm/customer-health?accountId=7");
    expect(r.text).toContain("/crm/customer-health?accountId=11");
    expect(r.html).toContain("/crm/customer-health?accountId=7");
    // Footer "Open Customer Health" link with no accountId
    expect(r.text).toContain("/crm/customer-health");
    expect(r.html).toContain('href="/crm/customer-health"');
  });

  it("honours CRM_HEALTH_DROP_DIGEST_URL env override for deep links", () => {
    const prev = process.env["CRM_HEALTH_DROP_DIGEST_URL"];
    process.env["CRM_HEALTH_DROP_DIGEST_URL"] =
      "https://hims.example.com/app/crm/customer-health";
    try {
      const r = renderHealthDropDigest(basePayload);
      expect(r.text).toContain(
        "https://hims.example.com/app/crm/customer-health?accountId=7",
      );
      expect(r.html).toContain(
        "https://hims.example.com/app/crm/customer-health?accountId=11",
      );
    } finally {
      if (prev === undefined) delete process.env["CRM_HEALTH_DROP_DIGEST_URL"];
      else process.env["CRM_HEALTH_DROP_DIGEST_URL"] = prev;
    }
  });

  it("escapes account names in HTML output", () => {
    const r = renderHealthDropDigest({
      ...basePayload,
      accounts: [
        {
          ...basePayload.accounts[0]!,
          accountName: "<Hostile> & Co.",
          accountCode: null,
        },
      ],
    });
    expect(r.html).toContain("&lt;Hostile&gt; &amp; Co.");
    expect(r.html).not.toContain("<Hostile>");
  });

  it("explains the unsubscribe / threshold-tweak path in the footer", () => {
    const r = renderHealthDropDigest(basePayload);
    expect(r.text).toContain("Adjust the threshold or unsubscribe");
    expect(r.html).toContain("Adjust the threshold");
    expect(r.html).toContain("unsubscribe in your notification preferences");
  });

  it("references the user's actual threshold in body and footer", () => {
    const r = renderHealthDropDigest({ ...basePayload, thresholdPts: 25 });
    expect(r.text).toContain("25+ pts");
    expect(r.html).toContain("25+ pts");
    expect(r.subject).toContain("≥ 25 pts");
  });
});

describe("isoWeekId", () => {
  it("matches the scheduler's weekId helper format (yyyy-Www)", () => {
    // Monday 2026-04-27 → ISO week 18 of 2026.
    const monday = new Date("2026-04-27T07:00:00Z");
    expect(isoWeekId(monday)).toBe("2026-W18");
  });

  it("treats Sunday as the previous week (ISO week starts Monday)", () => {
    const sunday = new Date("2026-05-03T23:59:00Z");
    // ISO week 18 spans Mon 27 Apr – Sun 03 May 2026.
    expect(isoWeekId(sunday)).toBe("2026-W18");
  });

  it("returns the same id for any day inside the same ISO week", () => {
    const wed = new Date("2026-04-29T12:00:00Z");
    const fri = new Date("2026-05-01T18:00:00Z");
    expect(isoWeekId(wed)).toBe(isoWeekId(fri));
  });
});
