import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mailCalls: Array<{ to: string | string[]; subject: string; text: string; html?: string }> = [];
let smtpConfigured = true;
let sendThrows = false;

vi.mock("../services/email", () => ({
  isEmailConfigured: vi.fn(() => smtpConfigured),
  sendMail: vi.fn(async (msg: { to: string | string[]; subject: string; text: string; html?: string }) => {
    if (sendThrows) throw new Error("smtp boom");
    mailCalls.push(msg);
    return true;
  }),
}));

import {
  buildHrPortalUrl,
  buildInvoiceDownloadUrl,
  sendConsolidatedInvoiceEmail,
  sendHrPortalWelcomeEmail,
} from "../services/vc/corporate-emails";

describe("vc/corporate-emails", () => {
  beforeEach(() => {
    mailCalls.length = 0;
    smtpConfigured = true;
    sendThrows = false;
    process.env["PUBLIC_BASE_URL"] = "https://hims.test";
  });
  afterEach(() => {
    delete process.env["PUBLIC_BASE_URL"];
  });

  it("builds expected URLs from PUBLIC_BASE_URL", () => {
    expect(buildHrPortalUrl("tok-abc")).toBe("https://hims.test/vc/hr/tok-abc");
    expect(buildInvoiceDownloadUrl("tok-abc", 42)).toBe(
      "https://hims.test/api/public/vc/hr/tok-abc/invoices/42",
    );
  });

  it("sends HR welcome email with portal link and company code", async () => {
    const ok = await sendHrPortalWelcomeEmail({
      corporateName: "Acme Co",
      contractCode: "ACME-001",
      hrPortalAdminEmail: "hr@acme.example",
      hrPortalToken: "tok-abc",
      companyCode: "ACME-HR-7K2P9",
      contactName: "Asha",
    });
    expect(ok).toBe(true);
    expect(mailCalls).toHaveLength(1);
    const m = mailCalls[0]!;
    expect(m.to).toBe("hr@acme.example");
    expect(m.subject).toContain("Acme Co");
    expect(m.text).toContain("https://hims.test/vc/hr/tok-abc");
    expect(m.text).toContain("ACME-HR-7K2P9");
    expect(m.html).toContain("ACME-HR-7K2P9");
  });

  it("skips when no recipient is set", async () => {
    const ok = await sendHrPortalWelcomeEmail({
      corporateName: "Acme",
      contractCode: "ACME-001",
      hrPortalAdminEmail: null,
      hrPortalToken: "tok",
      companyCode: "ACME-HR-1",
    });
    expect(ok).toBe(false);
    expect(mailCalls).toHaveLength(0);
  });

  it("skips when SMTP is not configured", async () => {
    smtpConfigured = false;
    const ok = await sendHrPortalWelcomeEmail({
      corporateName: "Acme",
      contractCode: "ACME-001",
      hrPortalAdminEmail: "hr@acme.example",
      hrPortalToken: "tok",
      companyCode: "ACME-HR-1",
    });
    expect(ok).toBe(false);
    expect(mailCalls).toHaveLength(0);
  });

  it("invoice email links to the token-scoped download endpoint", async () => {
    const ok = await sendConsolidatedInvoiceEmail({
      corporateName: "Acme Co",
      contractCode: "ACME-001",
      hrPortalAdminEmail: "hr@acme.example",
      hrPortalToken: "tok-abc",
      invoiceId: 17,
      invoiceNo: "VCC-9-202604",
      billingMonth: "2026-04-01",
      totalAmount: 12345.67,
      currency: "INR",
      consultations: 42,
    });
    expect(ok).toBe(true);
    expect(mailCalls).toHaveLength(1);
    const m = mailCalls[0]!;
    expect(m.subject).toContain("VCC-9-202604");
    expect(m.subject).toContain("2026-04");
    expect(m.text).toContain(
      "https://hims.test/api/public/vc/hr/tok-abc/invoices/17",
    );
    expect(m.text).toContain("INR 12345.67");
    expect(m.html).toContain("Download invoice");
  });

  it("invoice email prefers stored pdfUrl when present", async () => {
    const ok = await sendConsolidatedInvoiceEmail({
      corporateName: "Acme Co",
      contractCode: "ACME-001",
      hrPortalAdminEmail: "hr@acme.example",
      hrPortalToken: "tok-abc",
      invoiceId: 17,
      invoiceNo: "VCC-9-202604",
      billingMonth: "2026-04-01",
      totalAmount: 100,
      currency: "INR",
      consultations: 1,
      pdfUrl: "https://cdn.example/invoices/9-202604.pdf",
    });
    expect(ok).toBe(true);
    expect(mailCalls[0]!.text).toContain(
      "https://cdn.example/invoices/9-202604.pdf",
    );
    expect(mailCalls[0]!.text).not.toContain("/api/public/vc/hr/");
  });

  it("transport errors do not throw — caller can keep working", async () => {
    sendThrows = true;
    const ok = await sendConsolidatedInvoiceEmail({
      corporateName: "Acme Co",
      contractCode: "ACME-001",
      hrPortalAdminEmail: "hr@acme.example",
      hrPortalToken: "tok-abc",
      invoiceId: 17,
      invoiceNo: "VCC-9-202604",
      billingMonth: "2026-04-01",
      totalAmount: 100,
      currency: "INR",
      consultations: 1,
    });
    expect(ok).toBe(false);
  });
});
