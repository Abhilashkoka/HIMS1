import { describe, it, expect, afterEach } from "vitest";
import {
  renderBranchDigest,
  buildOverrideCsv,
  buildCsvFilename,
  renderImmediateOverrideEmail,
  getOverridePackAttachMaxBytes,
  overridePackByteLength,
  DEFAULT_ATTACH_MAX_BYTES,
  type OverrideInvoiceRow,
  type ImmediateOverrideContext,
} from "../services/finance-override-digest";

const branch = { id: 7, name: "Whitefield Hospital", code: "WHT", org_id: 1 };

const sampleInvoices: OverrideInvoiceRow[] = [
  {
    id: 101,
    system_reference: "PI-2026-00101",
    invoice_number: "INV/A/001",
    invoice_date: new Date("2026-04-15T00:00:00Z"),
    supplier_code: "SUP-A",
    supplier_name: "Acme Surgicals",
    branch_id: 7,
    branch_name: "Whitefield Hospital",
    total_amount: 80000,
    breach_value: 1500,
    match_status: "failed",
    override_at: new Date("2026-04-15T10:30:00Z"),
    override_by_name: "Alice",
    override_reason: "Approved due to urgent need",
  },
  {
    id: 102,
    system_reference: "PI-2026-00102",
    invoice_number: "INV/B/077",
    invoice_date: new Date("2026-04-16T00:00:00Z"),
    supplier_code: "SUP-B",
    supplier_name: 'Bharat "Med" Co, Ltd.',
    branch_id: 7,
    branch_name: "Whitefield Hospital",
    total_amount: 44500.5,
    breach_value: 250.75,
    match_status: "failed",
    override_at: new Date("2026-04-16T14:00:00Z"),
    override_by_name: "Bob",
    override_reason: "=SUM(BAD)",
  },
];

const stats = {
  totalOverrides: 5,
  totalAmount: 124500.5,
  byUser: [
    { user_id: 1, user_name: "Alice", override_count: 3, total_amount: 80000 },
    { user_id: 2, user_name: "Bob", override_count: 2, total_amount: 44500.5 },
  ],
  invoices: sampleInvoices,
  windowFrom: new Date("2026-04-13T00:00:00Z"),
  windowTo: new Date("2026-04-20T00:00:00Z"),
};

describe("renderBranchDigest", () => {
  it("subject mentions branch and override count", () => {
    const r = renderBranchDigest(branch, stats);
    expect(r.subject).toContain("Whitefield Hospital");
    expect(r.subject).toContain("5");
    expect(r.subject).toContain("override");
  });

  it("text body lists totals and top approvers", () => {
    const r = renderBranchDigest(branch, stats);
    expect(r.text).toContain("Total overrides:");
    expect(r.text).toContain("Total invoice value:");
    expect(r.text).toContain("Alice");
    expect(r.text).toContain("Bob");
    expect(r.text).toContain("Open the filtered approvals view:");
  });

  it("html body contains a deep link with the branch filter", () => {
    const r = renderBranchDigest(branch, stats);
    expect(r.html).toContain("branch_id=7");
    expect(r.html).toContain("match_overridden=true");
    expect(r.html).toContain("from_date=2026-04-13");
    // to_date is inclusive — subtract 1ms then format as YYYY-MM-DD
    expect(r.html).toContain("to_date=2026-04-19");
  });

  it("singularises subject when only one override", () => {
    const r = renderBranchDigest(branch, {
      ...stats,
      totalOverrides: 1,
      byUser: [stats.byUser[0]!],
    });
    expect(r.subject).toMatch(/1 three-way-match override this week/);
  });

  it("renders an empty state when there are no overrides", () => {
    const r = renderBranchDigest(branch, {
      ...stats,
      totalOverrides: 0,
      totalAmount: 0,
      byUser: [],
      invoices: [],
    });
    expect(r.html).toContain("(no overrides this week)");
    expect(r.text).toContain("(none)");
  });

  it("body mentions the attached CSV audit pack", () => {
    const r = renderBranchDigest(branch, stats);
    expect(r.text.toLowerCase()).toContain("csv");
    expect(r.text.toLowerCase()).toContain("attached");
    expect(r.html.toLowerCase()).toContain("csv");
    expect(r.html.toLowerCase()).toContain("attached");
  });

  it("inline mode is the default when no delivery is supplied", () => {
    const r = renderBranchDigest(branch, stats);
    expect(r.text).toContain("is attached to");
    expect(r.text).not.toContain("too large to attach");
    expect(r.html).not.toContain("too large to attach");
  });

  it("link mode swaps the attachment note for a signed download link", () => {
    const r = renderBranchDigest(branch, stats, {
      mode: "link",
      downloadUrl: "https://storage.example.com/signed?token=abc123",
      expiresAt: "2026-04-27T09:00:00Z",
      sizeBytes: 3.4 * 1024 * 1024,
    });
    // No more "attached" promise — the pack is a link now.
    expect(r.text).toContain("too large to attach");
    expect(r.text).toContain("https://storage.example.com/signed?token=abc123");
    expect(r.text).toContain("3.4 MB");
    expect(r.text).toContain("expires 2026-04-27 09:00 UTC");
    expect(r.text).not.toContain("is attached to");

    expect(r.html).toContain("too large to attach");
    expect(r.html).toContain("https://storage.example.com/signed?token=abc123");
    expect(r.html).toContain("Download the override audit pack");
    expect(r.html).toContain("3.4 MB");
    expect(r.html).toContain("expires 2026-04-27 09:00 UTC");
  });

  it("link mode escapes a hostile download URL in the html", () => {
    const r = renderBranchDigest(branch, stats, {
      mode: "link",
      downloadUrl: 'https://x/"><script>alert(1)</script>',
      expiresAt: "2026-04-27T09:00:00Z",
      sizeBytes: 5 * 1024 * 1024,
    });
    expect(r.html).not.toContain("<script>alert(1)</script>");
    expect(r.html).toContain("&lt;script&gt;");
  });

  it("link mode still works without size/expiry metadata", () => {
    const r = renderBranchDigest(branch, stats, {
      mode: "link",
      downloadUrl: "https://storage.example.com/signed",
    });
    expect(r.text).toContain("too large to attach");
    expect(r.text).toContain("https://storage.example.com/signed");
    expect(r.html).toContain("Download the override audit pack");
  });
});

describe("override pack attachment cap", () => {
  const KEY = "FINANCE_OVERRIDE_DIGEST_ATTACH_MAX_BYTES";
  afterEach(() => {
    delete process.env[KEY];
  });

  it("defaults to 2 MB when unset", () => {
    delete process.env[KEY];
    expect(getOverridePackAttachMaxBytes()).toBe(DEFAULT_ATTACH_MAX_BYTES);
    expect(DEFAULT_ATTACH_MAX_BYTES).toBe(2 * 1024 * 1024);
  });

  it("honours a valid override", () => {
    process.env[KEY] = "500000";
    expect(getOverridePackAttachMaxBytes()).toBe(500000);
  });

  it("falls back to the default for non-numeric or non-positive values", () => {
    for (const bad of ["", "abc", "0", "-1", "NaN"]) {
      process.env[KEY] = bad;
      expect(getOverridePackAttachMaxBytes()).toBe(DEFAULT_ATTACH_MAX_BYTES);
    }
  });

  it("measures the UTF-8 byte length of the CSV (BOM + multibyte aware)", () => {
    const csv = buildOverrideCsv(sampleInvoices);
    const bytes = overridePackByteLength(csv);
    // Byte length must be at least the JS string length (multibyte chars add more).
    expect(bytes).toBeGreaterThanOrEqual(csv.length);
    // A small sample stays well under the 2 MB inline cap.
    expect(bytes).toBeLessThan(DEFAULT_ATTACH_MAX_BYTES);
  });

  it("a synthetic large pack exceeds the cap (the link branch trigger)", () => {
    const many: OverrideInvoiceRow[] = Array.from({ length: 20000 }, (_, i) => ({
      ...sampleInvoices[0]!,
      id: i,
      override_reason: "x".repeat(200),
    }));
    const csv = buildOverrideCsv(many);
    expect(overridePackByteLength(csv)).toBeGreaterThan(getOverridePackAttachMaxBytes());
  });
});

describe("buildOverrideCsv", () => {
  it("starts with a UTF-8 BOM and a header row matching the manual export", () => {
    const csv = buildOverrideCsv(sampleInvoices);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    const firstLine = csv.split("\r\n")[0]!.replace(/^\uFEFF/, "");
    expect(firstLine).toBe(
      "Invoice Reference,Invoice Number,Supplier Code,Supplier,Branch,Invoice Date,Invoice Total,Breach Value,Match Status,Approver,Overridden At,Override Reason",
    );
  });

  it("emits one row per invoice with formatted amounts, branch, and breach value", () => {
    const csv = buildOverrideCsv(sampleInvoices);
    expect(csv).toContain("PI-2026-00101");
    expect(csv).toContain("Acme Surgicals");
    expect(csv).toContain("Whitefield Hospital");
    expect(csv).toContain("80000.00");
    expect(csv).toContain("1500.00");
    expect(csv).toContain("250.75");
    expect(csv).toContain("2026-04-15");
    // Override timestamp serialised as ISO
    expect(csv).toContain("2026-04-15T10:30:00.000Z");
  });

  it("falls back to a branch-id stub when branch_name is missing", () => {
    const csv = buildOverrideCsv([
      { ...sampleInvoices[0]!, branch_name: null, branch_id: 42 },
    ]);
    expect(csv).toContain(",#42,");
  });

  it("escapes quotes and commas in supplier names", () => {
    const csv = buildOverrideCsv(sampleInvoices);
    expect(csv).toContain('"Bharat ""Med"" Co, Ltd."');
  });

  it("neutralises CSV formula-injection in override_reason", () => {
    const csv = buildOverrideCsv(sampleInvoices);
    // The leading `=` must be prefixed with a single quote so spreadsheets
    // do not evaluate it.
    expect(csv).toContain("'=SUM(BAD)");
    expect(csv).not.toMatch(/(^|,)=SUM\(BAD\)/);
  });

  it("returns header-only output when there are no invoices", () => {
    const csv = buildOverrideCsv([]);
    const lines = csv.replace(/^\uFEFF/, "").split("\r\n").filter(Boolean);
    expect(lines.length).toBe(1);
    expect(lines[0]).toContain("Invoice Reference");
  });
});

describe("buildCsvFilename", () => {
  it("uses the branch code when present", () => {
    expect(buildCsvFilename({ id: 7, code: "WHT" }, "2026-04-13", "2026-04-19"))
      .toBe("override-audit-WHT-2026-04-13-to-2026-04-19.csv");
  });

  it("falls back to a branch-id slug when no code", () => {
    expect(buildCsvFilename({ id: 7, code: null }, "2026-04-13", "2026-04-19"))
      .toBe("override-audit-branch-7-2026-04-13-to-2026-04-19.csv");
  });

  it("strips unsafe characters from a branch code", () => {
    const f = buildCsvFilename({ id: 9, code: "B/L A?" }, "2026-04-13", "2026-04-19");
    expect(f).not.toMatch(/[\/?\s]/);
    expect(f).toContain("override-audit-");
  });
});

const immediateCtx: ImmediateOverrideContext = {
  orgId: 1,
  branchId: 7,
  branchName: "Whitefield Hospital",
  invoiceId: 4242,
  invoiceRef: "PI/2026-27/000123",
  supplierName: "ACME Pharma",
  approverName: "Alice Approver",
  overrideReason: "Vendor PO updated post-receipt; price corrected manually.",
  totalAmount: 250000,
  breachSummary: [
    "line 1: unit price exceeds tolerance",
    "header: invoice total exceeds PO total",
  ],
  approvedAt: "2026-04-30T11:22:33Z",
};

describe("renderImmediateOverrideEmail", () => {
  it("subject identifies the high-value override and supplier", () => {
    const r = renderImmediateOverrideEmail(immediateCtx);
    expect(r.subject).toContain("High-value AP override");
    expect(r.subject).toContain("PI/2026-27/000123");
    expect(r.subject).toContain("ACME Pharma");
  });

  it("text body contains the same context as the digest entry", () => {
    const r = renderImmediateOverrideEmail(immediateCtx);
    // Same fields as the alert payload so finance leads see consistent
    // context across the immediate email and the weekly digest.
    expect(r.text).toContain("PI/2026-27/000123");
    expect(r.text).toContain("ACME Pharma");
    expect(r.text).toContain("Alice Approver");
    expect(r.text).toContain("price corrected manually");
    // fmtAmount uses en-IN locale (lakhs separator).
    expect(r.text).toContain("2,50,000.00");
    expect(r.text).toContain("line 1: unit price exceeds tolerance");
    expect(r.text).toContain("header: invoice total exceeds PO total");
  });

  it("html body labels the email as high-value and lists every breach", () => {
    const r = renderImmediateOverrideEmail(immediateCtx);
    expect(r.html).toContain("HIGH-VALUE OVERRIDE");
    expect(r.html).toContain("PI/2026-27/000123");
    expect(r.html).toContain("ACME Pharma");
    expect(r.html).toContain("Whitefield Hospital");
    expect(r.html).toContain("line 1: unit price exceeds tolerance");
    expect(r.html).toContain("header: invoice total exceeds PO total");
  });

  it("falls back to a placeholder when no breach summary is supplied", () => {
    const r = renderImmediateOverrideEmail({ ...immediateCtx, breachSummary: [] });
    expect(r.text).toContain("(no breach detail captured)");
  });

  it("falls back to a placeholder when override reason is empty", () => {
    const r = renderImmediateOverrideEmail({ ...immediateCtx, overrideReason: "" });
    expect(r.text).toContain("(not provided)");
  });

  it("escapes HTML in user-supplied fields", () => {
    const r = renderImmediateOverrideEmail({
      ...immediateCtx,
      supplierName: "<script>alert(1)</script>",
      overrideReason: "x & y",
    });
    expect(r.html).not.toContain("<script>alert(1)</script>");
    expect(r.html).toContain("&lt;script&gt;");
    expect(r.html).toContain("x &amp; y");
  });
});
