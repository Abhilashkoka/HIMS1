/**
 * Unit tests for the daily follow-up digest renderer (Task #589).
 *
 * Covers the pure rendering layer of `followupDigestService.ts` so we
 * can lock the email shape without needing a live SMTP transport or a
 * Postgres connection. The send/idempotency path is exercised by an
 * integration test against the real DB.
 */
import { describe, expect, it } from "vitest";
import {
  renderFollowupDigest,
  type UserDigestPayload,
} from "../services/crm/followupDigestService";

const basePayload: UserDigestPayload = {
  userId: 42,
  email: "rep@example.com",
  fullName: "Asha Patel",
  orgId: 1,
  overdue: [
    {
      id: 101,
      taskTitle: "Send pricing follow-up",
      taskType: "call",
      priority: "high",
      status: "overdue",
      dueDate: new Date("2026-04-26T09:30:00Z"),
      branchId: 3,
      leadId: null,
      accountId: 7,
      dealId: null,
      accountName: "Acme Hospital",
      leadName: null,
      dealName: null,
    },
    {
      id: 102,
      taskTitle: "Quarterly health check call",
      taskType: "call",
      priority: "urgent",
      status: "overdue",
      dueDate: new Date("2026-04-25T15:00:00Z"),
      branchId: 3,
      leadId: 11,
      accountId: null,
      dealId: null,
      accountName: null,
      leadName: "Bigco RFP",
      dealName: null,
    },
  ],
  upcoming: [
    {
      id: 201,
      taskTitle: "Renewal kickoff meeting",
      taskType: "meeting",
      priority: "medium",
      status: "pending",
      dueDate: new Date("2026-05-01T10:00:00Z"),
      branchId: 3,
      leadId: null,
      accountId: 7,
      dealId: 9,
      accountName: "Acme Hospital",
      leadName: null,
      dealName: "Acme renewal Q3",
    },
  ],
};

describe("renderFollowupDigest", () => {
  it("subject mentions overdue count and pluralises correctly", () => {
    const r = renderFollowupDigest(basePayload);
    expect(r.subject).toContain("2 overdue follow-ups");
    expect(r.subject).toContain("HIMS");

    const oneOverdue = renderFollowupDigest({
      ...basePayload,
      overdue: [basePayload.overdue[0]!],
    });
    expect(oneOverdue.subject).toContain("1 overdue follow-up ");
    expect(oneOverdue.subject).not.toContain("1 overdue follow-ups");
  });

  it("greets the user by first name when available", () => {
    const r = renderFollowupDigest(basePayload);
    expect(r.text.startsWith("Hi Asha,")).toBe(true);
    expect(r.html).toContain("Hi Asha,");
  });

  it("falls back to a generic greeting when full name is empty", () => {
    const r = renderFollowupDigest({ ...basePayload, fullName: "" });
    expect(r.text.startsWith("Hi,")).toBe(true);
  });

  it("text body lists overdue items with related entity name", () => {
    const r = renderFollowupDigest(basePayload);
    expect(r.text).toContain("Send pricing follow-up — Acme Hospital");
    expect(r.text).toContain("Quarterly health check call — Bigco RFP");
    expect(r.text).toContain("Coming up in the next 7 days (1)");
    expect(r.text).toContain("Renewal kickoff meeting — Acme Hospital");
  });

  it("includes per-task deep links into /crm/customer-health", () => {
    const r = renderFollowupDigest(basePayload);
    expect(r.text).toContain("/crm/customer-health?taskId=101");
    expect(r.text).toContain("/crm/customer-health?taskId=102");
    expect(r.html).toContain("/crm/customer-health?taskId=201");
    // Index link with no taskId
    expect(r.text).toContain("/crm/customer-health");
    expect(r.html).toContain(
      'href="/crm/customer-health"',
    );
  });

  it("honours CRM_FOLLOWUPS_URL env override for deep links", () => {
    const prev = process.env["CRM_FOLLOWUPS_URL"];
    process.env["CRM_FOLLOWUPS_URL"] = "https://hims.example.com/app/crm/customer-health";
    try {
      const r = renderFollowupDigest(basePayload);
      expect(r.text).toContain(
        "https://hims.example.com/app/crm/customer-health?taskId=101",
      );
      expect(r.html).toContain(
        "https://hims.example.com/app/crm/customer-health?taskId=201",
      );
    } finally {
      if (prev === undefined) {
        delete process.env["CRM_FOLLOWUPS_URL"];
      } else {
        process.env["CRM_FOLLOWUPS_URL"] = prev;
      }
    }
  });

  it("renders an empty 'upcoming' section when there are none", () => {
    const r = renderFollowupDigest({ ...basePayload, upcoming: [] });
    expect(r.text).not.toContain("Coming up in the next 7 days");
    expect(r.html).not.toContain("Coming up in the next 7 days");
  });

  it("renders an empty-overdue placeholder for the html body", () => {
    const r = renderFollowupDigest({ ...basePayload, overdue: [] });
    expect(r.html).toContain("(none)");
    expect(r.text).toContain("(none)");
  });

  it("escapes HTML in task titles and entity names", () => {
    const malicious = renderFollowupDigest({
      ...basePayload,
      overdue: [
        {
          ...basePayload.overdue[0]!,
          taskTitle: "<script>alert(1)</script>",
          accountName: 'Hospital "X" & Co',
        },
      ],
      upcoming: [],
    });
    expect(malicious.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(malicious.html).toContain("Hospital &quot;X&quot; &amp; Co");
    expect(malicious.html).not.toContain("<script>");
  });

  it("includes a closing footer about why the user got the email", () => {
    const r = renderFollowupDigest(basePayload);
    expect(r.text).toContain(
      "You are receiving this because at least one follow-up task assigned to you is overdue.",
    );
    expect(r.html).toContain(
      "You are receiving this because at least one follow-up task assigned to you is overdue.",
    );
  });
});
