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
import jwt from "jsonwebtoken";
import {
  collectBranchOverrides,
  getFinanceLeadEmails,
  runFinanceOverrideDigest,
  sendImmediateOverrideEmail,
  getFinanceOverrideDigestSettings,
  updateFinanceOverrideDigestSettings,
  tickFinanceOverrideDigest,
} from "../services/finance-override-digest";
import {
  getDigestSettings,
  updateDigestSettings,
} from "../services/admin-alert-digest";
import { hasPermission } from "../services/rbac/engine";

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
  // Reuse the module-level `sendMailMock` (a real `vi.fn`) that the mocked
  // email module delegates to, rather than re-deriving it from the mocked
  // email module (which returns the plain wrapper arrow with no
  // `.mockClear`/`.mock` surface).

  function ctxFor(
    branchId: number,
    orgId: number,
    total: number,
    invoiceId = 9999,
  ) {
    return {
      orgId,
      branchId,
      branchName: "Branch A",
      invoiceId,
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
    // Distinct invoice id: the immediate-send dedup is keyed globally on
    // invoice_id, so reusing the id claimed by an earlier "sent" test would
    // make this one skip with `skipped_already_sent`.
    const r = await sendImmediateOverrideEmail(
      ctxFor(branchAId, orgAId, 200_000, 9998),
    );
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
    // and only to org-B finance leads. Distinct invoice id so the global
    // per-invoice dedup doesn't collide with earlier "sent" tests.
    sendMailMock.mockClear();
    const b = await sendImmediateOverrideEmail(
      ctxFor(branchBId, orgBId, 100_000, 9997),
    );
    expect(b.status).toBe("sent");
    expect(b.threshold).toBe(10_000);
    const call = sendMailMock.mock.calls[0]?.[0] as { to: string[] };
    expect(call.to).toContain(userBEmail.toLowerCase());
    expect(call.to).not.toContain(userAEmail.toLowerCase());
  });

  it("does not fire a second immediate email when the same override is re-approved", async () => {
    // Scope to org A explicitly: an earlier test sets org A's threshold to
    // 500k, so omitting the org arg here would leave that override in place
    // and the 200k send would skip below-threshold.
    await updateDigestSettings(
      { immediateEmailThreshold: 50_000 },
      undefined,
      orgAId,
    );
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

/**
 * Route-level coverage for the override-digest settings admin endpoints.
 *
 * NOTE on task drift: the original task brief referenced a `PATCH` verb and a
 * `POST .../send-now` endpoint. The shipped code instead exposes the settings
 * mutator as `PUT /admin/finance-override-digest-settings` and deliberately
 * does NOT expose a "send now" route (see the comment in `routes/admin.ts`:
 * the digest is process-global across every active branch, so a force-send
 * button would be a broken-access-control risk in multi-tenant deployments).
 * These tests therefore cover the endpoints that actually exist (GET + PUT)
 * and assert the `enabled=false` no-op directly against
 * `tickFinanceOverrideDigest`, which is what the brief was really after.
 *
 * The shared test setup mocks `hasPermission` to always allow, so role
 * enforcement (the 403 case) is exercised by overriding that mock to deny for
 * a single call while authenticating as a non-finance role. Org/super admins
 * bypass `requireRbac` entirely (see `require-permission.ts`), so the 403
 * subject must be a non-admin role.
 */
describe("finance override digest settings endpoints", () => {
  const RTAG = `__fodroute__${process.pid}`;
  let app: any;
  let request: any;
  let financeToken = "";
  let nurseToken = "";
  let nurseUserId = 0;
  let nurseBranchId = 0;
  let financeSessionId = 0;
  let nurseSessionId = 0;
  let originalSettings: Awaited<
    ReturnType<typeof getFinanceOverrideDigestSettings>
  > | null = null;
  const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";

  beforeAll(async () => {
    const mod = await import("../app");
    app = mod.default;
    const supertest = (await import("supertest")).default;
    request = () => supertest(app);

    // Reuse org A / branch A / finance user A seeded by the top-level
    // beforeAll. We just need an active session so the JWT authenticates.
    const fs = await db.execute(sql`
      INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
      VALUES (${userAId}, ${branchAId}, now(), now() + interval '1 hour', true)
      RETURNING id
    `);
    financeSessionId = Number((fs.rows[0] as any).id);
    financeToken = jwt.sign(
      {
        userId: userAId,
        username: `${TAG}-fa`,
        role: "finance_manager",
        branchId: branchAId,
        sessionId: financeSessionId,
        orgId: orgAId,
      },
      JWT_SECRET,
      { expiresIn: "1h" },
    );

    // A non-finance, non-admin user for the 403 role-enforcement case.
    const nu = await db.execute(sql`
      INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, branch_id, is_active)
      VALUES (${orgAId}, ${`${RTAG}-nurse`}, 'x', 'Nurse Route', ${`${RTAG}-nurse@example.com`}, 'nurse', ${branchAId}, true)
      RETURNING id
    `);
    nurseUserId = Number((nu.rows[0] as any).id);
    nurseBranchId = branchAId;
    const ns = await db.execute(sql`
      INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
      VALUES (${nurseUserId}, ${nurseBranchId}, now(), now() + interval '1 hour', true)
      RETURNING id
    `);
    nurseSessionId = Number((ns.rows[0] as any).id);
    nurseToken = jwt.sign(
      {
        userId: nurseUserId,
        username: `${RTAG}-nurse`,
        role: "nurse",
        branchId: nurseBranchId,
        sessionId: nurseSessionId,
        orgId: orgAId,
      },
      JWT_SECRET,
      { expiresIn: "1h" },
    );

    originalSettings = await getFinanceOverrideDigestSettings();
  });

  afterAll(async () => {
    // Restore the singleton so the route tests don't leak state into other
    // suites that read/write the same row.
    if (originalSettings) {
      await updateFinanceOverrideDigestSettings({
        enabled: originalSettings.enabled,
        hourOfDay: originalSettings.hourOfDay,
        minuteOfHour: originalSettings.minuteOfHour,
        dayOfWeek: originalSettings.dayOfWeek,
        timezone: originalSettings.timezone,
        emailEmptyWeeks: originalSettings.emailEmptyWeeks,
      });
    }
    await db.execute(
      sql`DELETE FROM auth_sessions WHERE id IN (${financeSessionId}, ${nurseSessionId})`,
    );
    await db.execute(sql`DELETE FROM auth_users WHERE username LIKE ${`${RTAG}-%`}`);
  });

  describe("GET /admin/finance-override-digest-settings", () => {
    it("returns 401 when unauthenticated", async () => {
      const res = await request().get("/api/admin/finance-override-digest-settings");
      expect(res.status).toBe(401);
    });

    it("returns 403 for an authenticated non-finance role", async () => {
      vi.mocked(hasPermission).mockResolvedValueOnce({ allowed: false } as any);
      const res = await request()
        .get("/api/admin/finance-override-digest-settings")
        .set("Authorization", `Bearer ${nurseToken}`);
      expect(res.status).toBe(403);
    });

    it("returns the singleton settings row including smtpConfigured", async () => {
      const res = await request()
        .get("/api/admin/finance-override-digest-settings")
        .set("Authorization", `Bearer ${financeToken}`);
      expect(res.status).toBe(200);
      // Shape of the persisted singleton.
      expect(res.body.frequency).toBe("weekly");
      expect(typeof res.body.enabled).toBe("boolean");
      expect(typeof res.body.hourOfDay).toBe("number");
      expect(typeof res.body.minuteOfHour).toBe("number");
      expect(typeof res.body.dayOfWeek).toBe("number");
      expect(typeof res.body.timezone).toBe("string");
      expect(typeof res.body.emailEmptyWeeks).toBe("boolean");
      // Route-only enrichment fields.
      expect(res.body).toHaveProperty("smtpConfigured");
      expect(typeof res.body.smtpConfigured).toBe("boolean");
      // email module is stubbed as configured for this suite.
      expect(res.body.smtpConfigured).toBe(true);
      expect(res.body).toHaveProperty("nextSendAt");
      expect(res.body).toHaveProperty("recentSends");
      expect(Array.isArray(res.body.recentSends)).toBe(true);
    });
  });

  describe("PUT /admin/finance-override-digest-settings", () => {
    it("returns 401 when unauthenticated", async () => {
      const res = await request()
        .put("/api/admin/finance-override-digest-settings")
        .send({ hourOfDay: 8 });
      expect(res.status).toBe(401);
    });

    it("returns 403 for an authenticated non-finance role", async () => {
      vi.mocked(hasPermission).mockResolvedValueOnce({ allowed: false } as any);
      const res = await request()
        .put("/api/admin/finance-override-digest-settings")
        .set("Authorization", `Bearer ${nurseToken}`)
        .send({ hourOfDay: 8 });
      expect(res.status).toBe(403);
    });

    it("rejects hourOfDay out of range (0-23)", async () => {
      const res = await request()
        .put("/api/admin/finance-override-digest-settings")
        .set("Authorization", `Bearer ${financeToken}`)
        .send({ hourOfDay: 24 });
      expect(res.status).toBe(400);
    });

    it("rejects minuteOfHour out of range (0-59)", async () => {
      const res = await request()
        .put("/api/admin/finance-override-digest-settings")
        .set("Authorization", `Bearer ${financeToken}`)
        .send({ minuteOfHour: 60 });
      expect(res.status).toBe(400);
    });

    it("rejects dayOfWeek out of range (0-6)", async () => {
      const res = await request()
        .put("/api/admin/finance-override-digest-settings")
        .set("Authorization", `Bearer ${financeToken}`)
        .send({ dayOfWeek: 7 });
      expect(res.status).toBe(400);
    });

    it("rejects an invalid IANA timezone", async () => {
      const res = await request()
        .put("/api/admin/finance-override-digest-settings")
        .set("Authorization", `Bearer ${financeToken}`)
        .send({ timezone: "Not/AReal_Zone" });
      expect(res.status).toBe(400);
    });

    it("rejects unknown fields (strict schema)", async () => {
      const res = await request()
        .put("/api/admin/finance-override-digest-settings")
        .set("Authorization", `Bearer ${financeToken}`)
        .send({ bogusField: true });
      expect(res.status).toBe(400);
    });

    it("persists a valid update and echoes smtpConfigured", async () => {
      const res = await request()
        .put("/api/admin/finance-override-digest-settings")
        .set("Authorization", `Bearer ${financeToken}`)
        .send({
          enabled: true,
          hourOfDay: 7,
          minuteOfHour: 30,
          dayOfWeek: 3,
          timezone: "Asia/Kolkata",
        });
      expect(res.status).toBe(200);
      expect(res.body.hourOfDay).toBe(7);
      expect(res.body.minuteOfHour).toBe(30);
      expect(res.body.dayOfWeek).toBe(3);
      expect(res.body.timezone).toBe("Asia/Kolkata");
      expect(res.body).toHaveProperty("smtpConfigured");

      // Confirm persistence via the service read path.
      const reread = await getFinanceOverrideDigestSettings();
      expect(reread.hourOfDay).toBe(7);
      expect(reread.minuteOfHour).toBe(30);
      expect(reread.dayOfWeek).toBe(3);
      expect(reread.timezone).toBe("Asia/Kolkata");
    });

    it("enabled=false is honoured by tickFinanceOverrideDigest (no-op)", async () => {
      const res = await request()
        .put("/api/admin/finance-override-digest-settings")
        .set("Authorization", `Bearer ${financeToken}`)
        .send({ enabled: false });
      expect(res.status).toBe(200);
      expect(res.body.enabled).toBe(false);

      // With the digest disabled the scheduler tick short-circuits to null
      // (no branches scanned, no mail sent).
      sendMailMock.mockClear();
      const result = await tickFinanceOverrideDigest();
      expect(result).toBeNull();
      expect(sendMailMock).not.toHaveBeenCalled();
    });
  });
});
