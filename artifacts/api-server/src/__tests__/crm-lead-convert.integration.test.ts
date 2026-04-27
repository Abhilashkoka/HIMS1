import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";

import { convertLead } from "../services/crm/leadService";
import type { CrmActor } from "../services/crm/types";

/**
 * Integration tests for `convertLead` against a real Postgres database.
 *
 * The unit tests mock `@workspace/db` and so never observe whether the
 * cross-table inserts (account + deal + lead update) actually land
 * atomically inside a single Drizzle transaction. This suite exercises the
 * real path so a Postgres-level regression (FK violation, swapped columns,
 * txn boundary slip) would fail the suite immediately.
 */

const TAG = `__crmlc_${process.pid}`;
const SHORT = `lc${process.pid}`.slice(0, 20);

let orgId = 0;
let branchId = 0;
let userId = 0;
let pipelineId = 0;
let firstStageId = 0;
let actor: CrmActor;

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

async function insertLead(opts: {
  name: string;
  company?: string | null;
  email?: string | null;
  phone?: string | null;
  estimatedValue?: string | null;
  productInterest?: string | null;
}): Promise<number> {
  const r = await exec(sql`
    INSERT INTO crm_leads
      (org_id, branch_id, lead_number, lead_name, company_name, phone, email,
       estimated_value, product_interest, lead_status, lead_source,
       assigned_to, created_by, updated_by)
    VALUES
      (${orgId}, ${branchId},
       ${`LEAD-TEST-${TAG}-${Math.random().toString(36).slice(2, 8)}`},
       ${opts.name}, ${opts.company ?? null}, ${opts.phone ?? null}, ${opts.email ?? null},
       ${opts.estimatedValue ?? null}, ${opts.productInterest ?? null},
       'new', 'website', ${userId}, ${userId}, ${userId})
    RETURNING id
  `);
  return Number((r.rows[0] as any).id);
}

beforeAll(async () => {
  const o = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-org`}, ${SHORT}, true) RETURNING id
  `);
  orgId = Number((o.rows[0] as any).id);

  const b = await exec(sql`
    INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
    VALUES (${orgId}, ${`${TAG}-br`}, ${`${TAG} branch`}, 'branch', true) RETURNING id
  `);
  branchId = Number((b.rows[0] as any).id);

  const u = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${orgId}, ${`${TAG}-u`}, 'x', 'CRM Tester', 'org_admin', ${branchId}, true)
    RETURNING id
  `);
  userId = Number((u.rows[0] as any).id);

  // Default pipeline + a single first stage at probability 25%.
  const p = await exec(sql`
    INSERT INTO crm_pipelines (org_id, branch_id, pipeline_name, pipeline_type, is_default, is_active)
    VALUES (${orgId}, ${branchId}, ${`${TAG}-pipe`}, 'sales', true, true) RETURNING id
  `);
  pipelineId = Number((p.rows[0] as any).id);

  const s = await exec(sql`
    INSERT INTO crm_pipeline_stages (pipeline_id, org_id, stage_name, stage_key, probability_pct, display_order)
    VALUES (${pipelineId}, ${orgId}, 'Discovery', 'disc', 25, 1) RETURNING id
  `);
  firstStageId = Number((s.rows[0] as any).id);

  // Anchor row: `crm_deals.deal_number` has a GLOBAL unique constraint, but
  // `generateNumber` only scopes its `MAX` lookup per-org. The seed data ships
  // with DEAL-2026-00001 in org_id=1, so without an anchor, this test's org
  // would also generate DEAL-2026-00001 and collide on the global unique
  // index. We seed a deal at org-derived suffix `${orgId * 1000}` so that
  // `generateNumber` returns sequential numbers above any other org's range.
  const anchorAcct = await exec(sql`
    INSERT INTO crm_accounts (org_id, branch_id, account_name, assigned_to, created_by, updated_by)
    VALUES (${orgId}, ${branchId}, ${`${TAG}-anchor-acct`}, ${userId}, ${userId}, ${userId})
    RETURNING id
  `);
  const anchorAcctId = Number((anchorAcct.rows[0] as any).id);
  const year = new Date().getUTCFullYear();
  const anchorSuffix = String(orgId * 1000).padStart(5, "0");
  await exec(sql`
    INSERT INTO crm_deals
      (org_id, branch_id, deal_number, account_id, pipeline_id, stage_id,
       deal_name, deal_value, probability_pct, weighted_value,
       assigned_to, created_by, updated_by)
    VALUES
      (${orgId}, ${branchId}, ${`DEAL-${year}-${anchorSuffix}`},
       ${anchorAcctId}, ${pipelineId}, ${firstStageId},
       'lead-convert anchor', '0', 0, '0',
       ${userId}, ${userId}, ${userId})
  `);

  actor = { userId, orgId, role: "org_admin", branchId };
});

afterAll(async () => {
  // Order matters because of FKs: deals → accounts; leads reference both.
  await pool.query(`DELETE FROM crm_deal_stage_history WHERE org_id = $1`, [orgId]);
  await pool.query(`DELETE FROM crm_tasks WHERE org_id = $1`, [orgId]);
  await pool.query(`DELETE FROM crm_ai_logs WHERE org_id = $1`, [orgId]);
  await pool.query(`DELETE FROM crm_deals WHERE org_id = $1`, [orgId]);
  await pool.query(`DELETE FROM crm_leads WHERE org_id = $1`, [orgId]);
  await pool.query(`DELETE FROM crm_accounts WHERE org_id = $1`, [orgId]);
  await pool.query(`DELETE FROM crm_pipeline_stages WHERE org_id = $1`, [orgId]);
  await pool.query(`DELETE FROM crm_pipelines WHERE org_id = $1`, [orgId]);
  await pool.query(`DELETE FROM auth_users WHERE id = $1`, [userId]);
  await pool.query(`DELETE FROM auth_branches WHERE id = $1`, [branchId]);
  await pool.query(`DELETE FROM auth_organizations WHERE id = $1`, [orgId]);
});

describe("convertLead integration (real Postgres)", () => {
  it("creates an account + deal and stamps the lead inside one transaction", async () => {
    const leadId = await insertLead({
      name: "Dr. Mehta",
      company: "Mehta Specialty Hospital",
      email: "drmehta@example.com",
      phone: "+919876543210",
      estimatedValue: "500000",
      productInterest: "HMIS",
    });

    const result = await convertLead(actor, leadId, { expectedCloseDays: 60 });

    expect(result.accountId).toBeGreaterThan(0);
    expect(result.dealId).toBeGreaterThan(0);
    expect(result.dealNumber).toMatch(/^DEAL-\d{4}-\d{5}$/);

    // Account row landed with the company name + carried over contact details.
    const acc = await pool.query(
      `SELECT account_name, primary_email, primary_phone, org_id, branch_id, assigned_to, lead_source
         FROM crm_accounts WHERE id = $1`,
      [result.accountId],
    );
    expect(acc.rows[0].account_name).toBe("Mehta Specialty Hospital");
    expect(acc.rows[0].primary_email).toBe("drmehta@example.com");
    expect(acc.rows[0].primary_phone).toBe("+919876543210");
    expect(Number(acc.rows[0].org_id)).toBe(orgId);
    expect(Number(acc.rows[0].branch_id)).toBe(branchId);
    expect(Number(acc.rows[0].assigned_to)).toBe(userId);
    expect(acc.rows[0].lead_source).toBe("website");

    // Deal row points at the new account, the seeded pipeline + first stage,
    // weighted at 25% of the lead's estimated value.
    const deal = await pool.query(
      `SELECT account_id, pipeline_id, stage_id, deal_value, probability_pct,
              weighted_value, converted_from_lead, expected_close_date, deal_name
         FROM crm_deals WHERE id = $1`,
      [result.dealId],
    );
    expect(Number(deal.rows[0].account_id)).toBe(result.accountId);
    expect(Number(deal.rows[0].pipeline_id)).toBe(pipelineId);
    expect(Number(deal.rows[0].stage_id)).toBe(firstStageId);
    expect(Number(deal.rows[0].deal_value)).toBe(500000);
    expect(Number(deal.rows[0].probability_pct)).toBe(25);
    expect(Number(deal.rows[0].weighted_value)).toBe(125000);
    expect(Number(deal.rows[0].converted_from_lead)).toBe(leadId);
    expect(deal.rows[0].deal_name).toContain("Mehta Specialty Hospital");

    // expected_close_date should be ~60 days from today.
    const closeDate = new Date(deal.rows[0].expected_close_date as Date);
    const diffDays = Math.round(
      (closeDate.getTime() - Date.now()) / (24 * 60 * 60 * 1000),
    );
    expect(diffDays).toBeGreaterThanOrEqual(58);
    expect(diffDays).toBeLessThanOrEqual(61);

    // Lead got stamped with conversion bookkeeping.
    const lead = await pool.query(
      `SELECT lead_status, converted_account_id, converted_deal_id, converted_by, converted_at
         FROM crm_leads WHERE id = $1`,
      [leadId],
    );
    expect(lead.rows[0].lead_status).toBe("converted");
    expect(Number(lead.rows[0].converted_account_id)).toBe(result.accountId);
    expect(Number(lead.rows[0].converted_deal_id)).toBe(result.dealId);
    expect(Number(lead.rows[0].converted_by)).toBe(userId);
    expect(lead.rows[0].converted_at).toBeTruthy();
  });

  it("falls back to the lead name as account name when companyName is missing", async () => {
    const leadId = await insertLead({ name: "Solo Practitioner", company: null });
    const result = await convertLead(actor, leadId);

    const acc = await pool.query(
      `SELECT account_name FROM crm_accounts WHERE id = $1`,
      [result.accountId],
    );
    expect(acc.rows[0].account_name).toBe("Solo Practitioner");
  });

  it("rejects a second conversion attempt without leaving a partial account/deal", async () => {
    const leadId = await insertLead({
      name: "Repeat Lead",
      company: "Repeat Hospital",
      estimatedValue: "10000",
    });
    await convertLead(actor, leadId);

    const accountsBefore = await pool.query(
      `SELECT COUNT(*)::int AS c FROM crm_accounts WHERE org_id = $1`,
      [orgId],
    );
    const dealsBefore = await pool.query(
      `SELECT COUNT(*)::int AS c FROM crm_deals WHERE org_id = $1`,
      [orgId],
    );

    await expect(convertLead(actor, leadId)).rejects.toThrow(/already converted/i);

    const accountsAfter = await pool.query(
      `SELECT COUNT(*)::int AS c FROM crm_accounts WHERE org_id = $1`,
      [orgId],
    );
    const dealsAfter = await pool.query(
      `SELECT COUNT(*)::int AS c FROM crm_deals WHERE org_id = $1`,
      [orgId],
    );
    expect(accountsAfter.rows[0].c).toBe(accountsBefore.rows[0].c);
    expect(dealsAfter.rows[0].c).toBe(dealsBefore.rows[0].c);
  });

  it("refuses to convert a lead owned by another tenant", async () => {
    const leadId = await insertLead({ name: "Cross-tenant Lead", company: "Other Hospital" });

    const foreignActor: CrmActor = {
      userId,
      orgId: orgId + 999_999,
      role: "org_admin",
      branchId: null,
    };

    await expect(convertLead(foreignActor, leadId)).rejects.toThrow(/not found/i);

    const lead = await pool.query(
      `SELECT lead_status, converted_account_id, converted_deal_id FROM crm_leads WHERE id = $1`,
      [leadId],
    );
    expect(lead.rows[0].lead_status).toBe("new");
    expect(lead.rows[0].converted_account_id).toBeNull();
    expect(lead.rows[0].converted_deal_id).toBeNull();
  });
});
