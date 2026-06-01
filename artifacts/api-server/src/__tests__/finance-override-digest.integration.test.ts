import "./setup";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

// Stub the SMTP transport so `runFinanceOverrideDigest` actually reaches the
// recipient-counting branch instead of short-circuiting on missing email
// config. We capture the most recent message so individual cases can assert
// on the outbound subject/attachments without going over a real wire.
const sendMailMock = vi.fn(async (_msg: any) => true);
vi.mock("../services/email", () => ({
  isEmailConfigured: () => true,
  sendMail: (msg: any) => sendMailMock(msg),
  getMailTransport: () => null,
}));

import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import {
  collectBranchOverrides,
  getFinanceLeadEmails,
  runFinanceOverrideDigest,
  sendImmediateOverrideEmail,
  getFinanceOverrideDigestSettings,
  updateFinanceOverrideDigestSettings,
} from "../services/finance-override-digest";
import {
  getDigestSettings,
  updateDigestSettings,
} from "../services/admin-alert-digest";

/**
 * Multi-org isolation guarantees for the weekly override digest.
 *
 * We seed two orgs (A, B), each with its own branch, finance manager, and an
 * override on a purchase invoice in the previous 7 days. Then we assert that
 * - `getFinanceLeadEmails(branchA, orgA)` only returns org-A users
 * - `collectBranchOverrides(branchA, orgA, ...)` only counts org-A overrides
 * and the symmetric assertions for org B.
 */

const TAG = `__fodtest__${process.pid}`;

let orgAId = 0;
let orgBId = 0;
let branchAId = 0;
let branchBId = 0;
let userAEmail = "";
let userBEmail = "";
let userAId = 0;
let userBId = 0;
let supplierAId = 0;
let supplierBId = 0;

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

beforeAll(async () => {
  // Importing the app triggers the finance bootstrap which adds the
  // `match_overridden` / `override_at` / `override_by` columns to
  // `fin_purchase_invoices`.
  await import("../app");
  // Give bootstrap a moment to apply ALTER TABLE statements.
  for (let i = 0; i < 30; i++) {
    const r = await db.execute(sql`
      SELECT 1 FROM information_schema.columns
       WHERE table_name='fin_purchase_invoices' AND column_name='match_overridden'
    `);
    if (r.rows.length > 0) break;
    await new Promise(res => setTimeout(res, 100));
  }

  // Two organisations
  const oa = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-orgA`}, ${`${TAG}A`}, true) RETURNING id
  `);
  orgAId = Number((oa.rows[0] as any).id);
  const ob = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-orgB`}, ${`${TAG}B`}, true) RETURNING id
  `);
  orgBId = Number((ob.rows[0] as any).id);

  // One branch per org
  const ba = await exec(sql`
    INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
    VALUES (${orgAId}, ${`${TAG}-brA`}, ${`${TAG} branch A`}, 'branch', true) RETURNING id
  `);
  branchAId = Number((ba.rows[0] as any).id);
  const bb = await exec(sql`
    INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
    VALUES (${orgBId}, ${`${TAG}-brB`}, ${`${TAG} branch B`}, 'branch', true) RETURNING id
  `);
  branchBId = Number((bb.rows[0] as any).id);

  // Finance lead per org (legacy `auth_users.role`).
  userAEmail = `${TAG}-fa@example.com`;
  const ua = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, branch_id, is_active)
    VALUES (${orgAId}, ${`${TAG}-fa`}, 'x', 'Finance A', ${userAEmail}, 'finance_manager', ${branchAId}, true)
    RETURNING id
  `);
  userAId = Number((ua.rows[0] as any).id);

  userBEmail = `${TAG}-fb@example.com`;
  const ub = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, branch_id, is_active)
    VALUES (${orgBId}, ${`${TAG}-fb`}, 'x', 'Finance B', ${userBEmail}, 'finance_manager', ${branchBId}, true)
    RETURNING id
  `);
  userBId = Number((ub.rows[0] as any).id);

  // Suppliers + an override invoice in each org.
  const sa = await pool.query(
    `INSERT INTO fin_suppliers (org_id, supplier_name, supplier_code) VALUES ($1,$2,$2) RETURNING id`,
    [orgAId, `${TAG}-supA`],
  );
  supplierAId = Number(sa.rows[0].id);
  const sb = await pool.query(
    `INSERT INTO fin_suppliers (org_id, supplier_name, supplier_code) VALUES ($1,$2,$2) RETURNING id`,
    [orgBId, `${TAG}-supB`],
  );
  supplierBId = Number(sb.rows[0].id);

  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  await pool.query(
    `INSERT INTO fin_purchase_invoices
       (org_id, branch_id, invoice_number, system_reference, supplier_id, invoice_date,
        gross_amount, total_amount, status, three_way_match,
        match_overridden, override_reason, override_by, override_at)
     VALUES ($1,$2,$3,$4,$5,CURRENT_DATE,
             10000, 10000, 'approved', true,
             true, 'price tolerance', $6, $7)`,
    [orgAId, branchAId, `${TAG}-INVA`, `${TAG}-INVA`, supplierAId, userAId, yesterday],
  );
  await pool.query(
    `INSERT INTO fin_purchase_invoices
       (org_id, branch_id, invoice_number, system_reference, supplier_id, invoice_date,
        gross_amount, total_amount, status, three_way_match,
        match_overridden, override_reason, override_by, override_at)
     VALUES ($1,$2,$3,$4,$5,CURRENT_DATE,
             20000, 20000, 'approved', true,
             true, 'qty tolerance', $6, $7)`,
    [orgBId, branchBId, `${TAG}-INVB`, `${TAG}-INVB`, supplierBId, userBId, yesterday],
  );
});

afterAll(async () => {
  // Cleanup in dependency order. Use TAG prefix to avoid touching seed data.
  await pool.query(`DELETE FROM fin_purchase_invoices WHERE invoice_number LIKE $1`, [`${TAG}-%`]);
  await pool.query(`DELETE FROM fin_suppliers WHERE supplier_code LIKE $1`, [`${TAG}-%`]);
  await exec(sql`DELETE FROM auth_users WHERE username LIKE ${`${TAG}-%`}`);
  await exec(sql`DELETE FROM auth_branches WHERE code LIKE ${`${TAG}-%`}`);
  await exec(sql`DELETE FROM auth_organizations WHERE short_code LIKE ${`${TAG}%`}`);
});

describe("finance override digest tenant isolation", () => {
  it("getFinanceLeadEmails for branch A only returns org-A finance leads", async () => {
    const emails = await getFinanceLeadEmails(branchAId, orgAId);
    expect(emails).toContain(userAEmail.toLowerCase());
    expect(emails).not.toContain(userBEmail.toLowerCase());
  });

  it("getFinanceLeadEmails for branch B only returns org-B finance leads", async () => {
    const emails = await getFinanceLeadEmails(branchBId, orgBId);
    expect(emails).toContain(userBEmail.toLowerCase());
    expect(emails).not.toContain(userAEmail.toLowerCase());
  });

  it("collectBranchOverrides for branch A only sees org-A invoices", async () => {
    const from = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const to = new Date(Date.now() + 60 * 1000);
    const stats = await collectBranchOverrides(branchAId, orgAId, from, to);
    expect(stats.totalOverrides).toBe(1);
    expect(stats.totalAmount).toBe(10000);
    expect(stats.byUser[0]?.user_id).toBe(userAId);
  });

  it("collectBranchOverrides for branch B only sees org-B invoices", async () => {
    const from = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const to = new Date(Date.now() + 60 * 1000);
    const stats = await collectBranchOverrides(branchBId, orgBId, from, to);
    expect(stats.totalOverrides).toBe(1);
    expect(stats.totalAmount).toBe(20000);
    expect(stats.byUser[0]?.user_id).toBe(userBId);
  });
});

describe("finance override digest configurable extra recipients", () => {
  let originalExtras: string[] = [];

  beforeAll(async () => {
    const cur = await getDigestSettings();
    originalExtras = cur.extraRecipients;
  });

  afterAll(async () => {
    await updateDigestSettings({ extraRecipients: originalExtras });
  });

  it("persists extraRecipients via the shared alert-digest settings row", async () => {
    const updated = await updateDigestSettings({
      extraRecipients: ["Ops@Example.COM", "  finance-watch@example.com  ", "not-an-email"],
    });
    // normalised: lowercased, trimmed, invalid filtered, sorted
    expect(updated.extraRecipients).toEqual([
      "finance-watch@example.com",
      "ops@example.com",
    ]);

    const reread = await getDigestSettings();
    expect(reread.extraRecipients).toEqual([
      "finance-watch@example.com",
      "ops@example.com",
    ]);
  });

  it("runForBranch sends to role + extra recipients when extras are configured", async () => {
    process.env["EMAIL_TRANSPORT"] = "log";
    await updateDigestSettings({ extraRecipients: ["ops@example.com"] });

    sendMailMock.mockClear();
    const results = await runFinanceOverrideDigest({ force: true });
    const branchA = results.find(x => x.branchId === branchAId);
    expect(branchA?.status).toBe("sent");
    // user A finance lead + ops extra = 2 unique recipients
    expect(branchA?.recipientCount).toBeGreaterThanOrEqual(2);

    // Outbound message for branch A must include a CSV attachment listing
    // the seeded override invoice.
    const branchACall = sendMailMock.mock.calls.find(([msg]) =>
      String(msg?.subject || "").includes(`${TAG} branch A`),
    );
    expect(branchACall).toBeTruthy();
    const msg = branchACall![0] as any;
    expect(Array.isArray(msg.attachments)).toBe(true);
    expect(msg.attachments).toHaveLength(1);
    const att = msg.attachments[0];
    expect(att.filename).toMatch(/^override-audit-.*\.csv$/);
    expect(att.contentType).toMatch(/^text\/csv/);
    const csv = String(att.content).replace(/^\uFEFF/, "");
    expect(csv.split("\r\n")[0]).toContain("Invoice Reference");
    // Seeded invoice reference must appear in CSV body
    expect(csv).toContain(`${TAG}-INVA`);
    // Body should mention the attachment exists.
    expect(String(msg.text).toLowerCase()).toContain("csv");
  });

  it("clearing extras leaves only role-derived recipients", async () => {
    process.env["EMAIL_TRANSPORT"] = "log";
    await updateDigestSettings({ extraRecipients: [] });

    const results = await runFinanceOverrideDigest({ force: true });
    const branchA = results.find(x => x.branchId === branchAId);
    expect(branchA?.status).toBe("sent");
    expect(branchA?.recipientCount).toBe(1); // only userA
  });
});

describe("sendImmediateOverrideEmail threshold gating", () => {
  let originalThreshold = 0;

  function ctxFor(branchId: number, orgId: number, total: number) {
    return {
      orgId,
      branchId,
      branchName: "Branch A",
      invoiceId: 9999,
      invoiceRef: "PI/IMM/0001",
      supplierName: "Imm Supplier",
      approverName: "Approver Name",
      overrideReason: "test override",
      totalAmount: total,
      breachSummary: ["line 1: unit price exceeds tolerance"],
      approvedAt: new Date().toISOString(),
    };
  }

  beforeAll(async () => {
    const cur = await getDigestSettings(orgAId);
    originalThreshold = cur.immediateEmailThreshold;
  });

  afterAll(async () => {
    await updateDigestSettings(
      { immediateEmailThreshold: originalThreshold },
      undefined,
      orgAId,
    );
  });

  it("does not send when threshold is 0 (feature disabled)", async () => {
    await updateDigestSettings({ immediateEmailThreshold: 0 }, undefined, orgAId);
    sendMailMock.mockClear();
    const r = await sendImmediateOverrideEmail(ctxFor(branchAId, orgAId, 999_999_999));
    expect(r.status).toBe("skipped_threshold_disabled");
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it("does not send when total is at or below threshold", async () => {
    await updateDigestSettings(
      { immediateEmailThreshold: 100_000 },
      undefined,
      orgAId,
    );
    sendMailMock.mockClear();
    const r = await sendImmediateOverrideEmail(ctxFor(branchAId, orgAId, 100_000));
    expect(r.status).toBe("skipped_below_threshold");
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it("sends to org-A finance leads only when total exceeds threshold", async () => {
    await updateDigestSettings(
      { immediateEmailThreshold: 50_000 },
      undefined,
      orgAId,
    );
    sendMailMock.mockClear();
    const r = await sendImmediateOverrideEmail(ctxFor(branchAId, orgAId, 200_000));
    expect(r.status).toBe("sent");
    expect(r.recipientCount).toBeGreaterThanOrEqual(1);
    expect(sendMailMock).toHaveBeenCalledTimes(1);

    const call = sendMailMock.mock.calls[0]?.[0] as { to: string[] };
    expect(call.to).toContain(userAEmail.toLowerCase());
    // org isolation: must NOT include the org-B finance lead
    expect(call.to).not.toContain(userBEmail.toLowerCase());
  });

  it("includes configured extra recipients on the immediate email", async () => {
    await updateDigestSettings(
      {
        immediateEmailThreshold: 50_000,
        extraRecipients: ["watch@example.com"],
      },
      undefined,
      orgAId,
    );
    sendMailMock.mockClear();
    const r = await sendImmediateOverrideEmail(ctxFor(branchAId, orgAId, 200_000));
    expect(r.status).toBe("sent");
    const call = sendMailMock.mock.calls[0]?.[0] as { to: string[] };
    expect(call.to).toContain("watch@example.com");
    await updateDigestSettings({ extraRecipients: [] }, undefined, orgAId);
  });

  it("uses each org's own threshold independently", async () => {
    // org A: high threshold (only very large overrides fire); org B: low.
    await updateDigestSettings(
      { immediateEmailThreshold: 500_000 },
      undefined,
      orgAId,
    );
    await updateDigestSettings(
      { immediateEmailThreshold: 10_000 },
      undefined,
      orgBId,
    );

    // A 100k override is BELOW org A's threshold → no immediate email.
    sendMailMock.mockClear();
    const a = await sendImmediateOverrideEmail(ctxFor(branchAId, orgAId, 100_000));
    expect(a.status).toBe("skipped_below_threshold");
    expect(a.threshold).toBe(500_000);
    expect(sendMailMock).not.toHaveBeenCalled();

    // The same 100k override in org B is ABOVE org B's threshold → sends,
    // and only to org-B finance leads.
    sendMailMock.mockClear();
    const b = await sendImmediateOverrideEmail(ctxFor(branchBId, orgBId, 100_000));
    expect(b.status).toBe("sent");
    expect(b.threshold).toBe(10_000);
    const call = sendMailMock.mock.calls[0]?.[0] as { to: string[] };
    expect(call.to).toContain(userBEmail.toLowerCase());
    expect(call.to).not.toContain(userAEmail.toLowerCase());
  });

  it("does not fire a second immediate email when the same override is re-approved", async () => {
    await updateDigestSettings({ immediateEmailThreshold: 50_000 });
    // Use a unique invoice id so this test is independent of any marker
    // left behind by earlier "sent" assertions above.
    const uniqueInvoiceId = 7_654_321;
    const ctx = {
      ...ctxFor(branchAId, orgAId, 200_000),
      invoiceId: uniqueInvoiceId,
    };

    sendMailMock.mockClear();
    const first = await sendImmediateOverrideEmail(ctx);
    expect(first.status).toBe("sent");
    expect(sendMailMock).toHaveBeenCalledTimes(1);

    // Re-approving the same invoice must NOT send again.
    sendMailMock.mockClear();
    const second = await sendImmediateOverrideEmail(ctx);
    expect(second.status).toBe("skipped_already_sent");
    expect(sendMailMock).not.toHaveBeenCalled();
  });
});

/**
 * Empty-week behaviour. We seed a self-contained org/branch/finance-lead with
 * NO override invoices and assert that the `emailEmptyWeeks` setting controls
 * whether that branch is mailed an empty "no overrides" pack or skipped.
 */
describe("finance override digest empty-week toggle", () => {
  const EMPTY_TAG = `__fodempty__${process.pid}`;
  let emptyBranchId = 0;
  let emptyOrgId = 0;
  let emptyUserEmail = "";
  let originalEmailEmptyWeeks = false;

  beforeAll(async () => {
    await import("../app");
    const o = await db.execute(sql`
      INSERT INTO auth_organizations (name, short_code, is_active)
      VALUES (${`${EMPTY_TAG}-org`}, ${`${EMPTY_TAG}`.slice(0, 12)}, true) RETURNING id
    `);
    emptyOrgId = Number((o.rows[0] as any).id);
    const b = await db.execute(sql`
      INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
      VALUES (${emptyOrgId}, ${`${EMPTY_TAG}-br`}, ${`${EMPTY_TAG} branch`}, 'branch', true) RETURNING id
    `);
    emptyBranchId = Number((b.rows[0] as any).id);
    emptyUserEmail = `${EMPTY_TAG}-fl@example.com`;
    await db.execute(sql`
      INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, branch_id, is_active)
      VALUES (${emptyOrgId}, ${`${EMPTY_TAG}-fl`}, 'x', 'Empty Finance', ${emptyUserEmail}, 'finance_manager', ${emptyBranchId}, true)
    `);
    const cur = await getFinanceOverrideDigestSettings();
    originalEmailEmptyWeeks = cur.emailEmptyWeeks;
  });

  afterAll(async () => {
    await updateFinanceOverrideDigestSettings({ emailEmptyWeeks: originalEmailEmptyWeeks });
    await db.execute(sql`DELETE FROM auth_users WHERE username LIKE ${`${EMPTY_TAG}-%`}`);
    await db.execute(sql`DELETE FROM auth_branches WHERE code LIKE ${`${EMPTY_TAG}-%`}`);
    await db.execute(sql`DELETE FROM auth_organizations WHERE name LIKE ${`${EMPTY_TAG}-%`}`);
  });

  it("the empty branch genuinely has zero overrides in the window", async () => {
    const from = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const to = new Date(Date.now() + 60 * 1000);
    const stats = await collectBranchOverrides(emptyBranchId, emptyOrgId, from, to);
    expect(stats.totalOverrides).toBe(0);
  });

  it("skip-empty mode: logs skipped_no_overrides and does NOT email the empty branch", async () => {
    process.env["EMAIL_TRANSPORT"] = "log";
    await updateFinanceOverrideDigestSettings({ emailEmptyWeeks: false });
    sendMailMock.mockClear();

    const results = await runFinanceOverrideDigest({ force: true });
    const empty = results.find(x => x.branchId === emptyBranchId);
    expect(empty?.status).toBe("skipped_no_overrides");
    expect(empty?.overrideCount).toBe(0);
    expect(empty?.recipientCount).toBe(0);

    // No outbound message should target the empty branch.
    const emptyCall = sendMailMock.mock.calls.find(([msg]) =>
      String(msg?.subject || "").includes(`${EMPTY_TAG} branch`),
    );
    expect(emptyCall).toBeUndefined();
  });

  it("send-empty mode: emails the empty branch a header-only CSV pack", async () => {
    process.env["EMAIL_TRANSPORT"] = "log";
    await updateFinanceOverrideDigestSettings({ emailEmptyWeeks: true });
    sendMailMock.mockClear();

    const results = await runFinanceOverrideDigest({ force: true });
    const empty = results.find(x => x.branchId === emptyBranchId);
    expect(empty?.status).toBe("sent");
    expect(empty?.overrideCount).toBe(0);
    expect(empty?.recipientCount).toBeGreaterThanOrEqual(1);

    const emptyCall = sendMailMock.mock.calls.find(([msg]) =>
      String(msg?.subject || "").includes(`${EMPTY_TAG} branch`),
    );
    expect(emptyCall).toBeTruthy();
    const msg = emptyCall![0] as any;
    // Subject reflects zero overrides for the week.
    expect(String(msg.subject)).toContain("0 three-way-match override");
    // A CSV is still attached, but it is header-only (no data rows).
    expect(Array.isArray(msg.attachments)).toBe(true);
    expect(msg.attachments).toHaveLength(1);
    const csv = String(msg.attachments[0].content).replace(/^\uFEFF/, "");
    const rows = csv.split("\r\n").filter(Boolean);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain("Invoice Reference");
  });

  it("persists the emailEmptyWeeks setting across reads", async () => {
    await updateFinanceOverrideDigestSettings({ emailEmptyWeeks: true });
    expect((await getFinanceOverrideDigestSettings()).emailEmptyWeeks).toBe(true);
    await updateFinanceOverrideDigestSettings({ emailEmptyWeeks: false });
    expect((await getFinanceOverrideDigestSettings()).emailEmptyWeeks).toBe(false);
  });
});
