import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";

import { acceptProposal } from "../services/crm/proposalService";
import type { CrmActor } from "../services/crm/types";

/**
 * Integration tests for `acceptProposal` against a real Postgres database.
 *
 * `acceptProposal` is the most multi-table mutation in the proposal service:
 * it stamps the proposal row "accepted" AND inserts a brand-new contract row
 * inside one Drizzle transaction. The unit/branch-isolation suites mock the
 * database, so the actual cross-table commit and contract FK linkage are
 * never observed against Postgres. This suite seeds a self-contained tenant
 * and asserts:
 *
 *   1. Happy path — proposal goes accepted, a contract is inserted with the
 *      correct `proposal_id`, `account_id`, `deal_id`, value/dates and the
 *      generated CNT-YYYY-NNNNN number is returned.
 *   2. Re-accepting an already-accepted proposal throws and leaves the
 *      previously-created contract untouched (no duplicate contract row).
 *   3. The proposal carries the optional signature fields when supplied.
 */

const TAG = `__crmpa_${process.pid}`;
const SHORT = `pa${process.pid}`.slice(0, 20);

let orgId = 0;
let branchId = 0;
let userId = 0;
let pipelineId = 0;
let stageId = 0;
let accountId = 0;
let dealId = 0;
let actor: CrmActor;

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

async function insertProposal(opts: {
  total: string;
  monthlyRecurring?: string | null;
  status?: "draft" | "sent" | "accepted" | "rejected";
}): Promise<number> {
  const propNumber = `PROP-TEST-${TAG}-${Math.random().toString(36).slice(2, 8)}`;
  const r = await exec(sql`
    INSERT INTO crm_proposals
      (org_id, branch_id, proposal_number, deal_id, account_id,
       proposal_title, proposal_status, version_number, validity_days,
       subtotal, total_amount, monthly_recurring,
       created_by, updated_by)
    VALUES
      (${orgId}, ${branchId}, ${propNumber}, ${dealId}, ${accountId},
       ${`${TAG}-prop`}, ${opts.status ?? "sent"}, 1, 30,
       ${opts.total}, ${opts.total}, ${opts.monthlyRecurring ?? null},
       ${userId}, ${userId})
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
    VALUES (${orgId}, ${`${TAG}-u`}, 'x', 'CRM Tester', 'org_admin', ${branchId}, true) RETURNING id
  `);
  userId = Number((u.rows[0] as any).id);

  const p = await exec(sql`
    INSERT INTO crm_pipelines (org_id, branch_id, pipeline_name, pipeline_type, is_default, is_active)
    VALUES (${orgId}, ${branchId}, ${`${TAG}-pipe`}, 'sales', true, true) RETURNING id
  `);
  pipelineId = Number((p.rows[0] as any).id);
  const s = await exec(sql`
    INSERT INTO crm_pipeline_stages (pipeline_id, org_id, stage_name, stage_key, probability_pct, display_order)
    VALUES (${pipelineId}, ${orgId}, 'Proposal', 'prop', 70, 1) RETURNING id
  `);
  stageId = Number((s.rows[0] as any).id);

  const acc = await exec(sql`
    INSERT INTO crm_accounts (org_id, branch_id, account_name, assigned_to, created_by, updated_by)
    VALUES (${orgId}, ${branchId}, ${`${TAG}-acct`}, ${userId}, ${userId}, ${userId})
    RETURNING id
  `);
  accountId = Number((acc.rows[0] as any).id);

  // Anchor row for the GLOBAL deal_number unique constraint — see the
  // matching comment in `crm-lead-convert.integration.test.ts`. We don't
  // mint deals via generateNumber in this suite, but the seeded deal here
  // would otherwise still collide with another suite's anchor.
  const year = new Date().getUTCFullYear();
  const dealNum = `DEAL-${year}-${String(orgId * 1000 + 7).padStart(5, "0")}`;
  const d = await exec(sql`
    INSERT INTO crm_deals
      (org_id, branch_id, deal_number, account_id, pipeline_id, stage_id,
       deal_name, deal_value, probability_pct, weighted_value,
       assigned_to, created_by, updated_by)
    VALUES
      (${orgId}, ${branchId}, ${dealNum}, ${accountId}, ${pipelineId}, ${stageId},
       'proposal-accept anchor deal', '500000', 70, '350000',
       ${userId}, ${userId}, ${userId})
    RETURNING id
  `);
  dealId = Number((d.rows[0] as any).id);

  actor = { userId, orgId, role: "org_admin", branchId };
});

afterAll(async () => {
  await pool.query(`DELETE FROM crm_contracts WHERE org_id = $1`, [orgId]);
  await pool.query(`DELETE FROM crm_proposal_line_items WHERE org_id = $1`, [orgId]);
  await pool.query(`DELETE FROM crm_proposals WHERE org_id = $1`, [orgId]);
  await pool.query(`DELETE FROM crm_deal_stage_history WHERE org_id = $1`, [orgId]);
  await pool.query(`DELETE FROM crm_tasks WHERE org_id = $1`, [orgId]);
  await pool.query(`DELETE FROM crm_ai_logs WHERE org_id = $1`, [orgId]);
  await pool.query(`DELETE FROM crm_deals WHERE org_id = $1`, [orgId]);
  await pool.query(`DELETE FROM crm_pipeline_stages WHERE org_id = $1`, [orgId]);
  await pool.query(`DELETE FROM crm_pipelines WHERE org_id = $1`, [orgId]);
  await pool.query(`DELETE FROM crm_accounts WHERE org_id = $1`, [orgId]);
  await pool.query(`DELETE FROM auth_users WHERE id = $1`, [userId]);
  await pool.query(`DELETE FROM auth_branches WHERE id = $1`, [branchId]);
  await pool.query(`DELETE FROM auth_organizations WHERE id = $1`, [orgId]);
});

describe("acceptProposal integration (real Postgres)", () => {
  it("flips the proposal to accepted and spawns a contract in one transaction", async () => {
    const proposalId = await insertProposal({
      total: "500000.00",
      monthlyRecurring: "41666.67",
      status: "sent",
    });

    const result = await acceptProposal(actor, proposalId, "Dr. Sharma", "10.0.0.1");

    expect(result.proposalId).toBe(proposalId);
    expect(result.contractId).toBeGreaterThan(0);
    expect(result.contractNumber).toMatch(/^CNT-\d{4}-\d{5}$/);

    const prop = await pool.query(
      `SELECT proposal_status, accepted_at, signed_by_name, signature_ip, signed_at
         FROM crm_proposals WHERE id = $1`,
      [proposalId],
    );
    expect(prop.rows[0].proposal_status).toBe("accepted");
    expect(prop.rows[0].accepted_at).toBeTruthy();
    expect(prop.rows[0].signed_by_name).toBe("Dr. Sharma");
    expect(prop.rows[0].signature_ip).toBe("10.0.0.1");
    expect(prop.rows[0].signed_at).toBeTruthy();

    const contract = await pool.query(
      `SELECT proposal_id, account_id, deal_id, contract_value, monthly_value,
              contract_status, contract_type, start_date, end_date,
              renewal_reminder_days, renewal_status, auto_renew, created_by
         FROM crm_contracts WHERE id = $1`,
      [result.contractId],
    );
    expect(Number(contract.rows[0].proposal_id)).toBe(proposalId);
    expect(Number(contract.rows[0].account_id)).toBe(accountId);
    expect(Number(contract.rows[0].deal_id)).toBe(dealId);
    expect(Number(contract.rows[0].contract_value)).toBe(500000);
    expect(Number(contract.rows[0].monthly_value)).toBeCloseTo(41666.67, 2);
    expect(contract.rows[0].contract_status).toBe("active");
    expect(contract.rows[0].contract_type).toBe("subscription");
    expect(Number(contract.rows[0].renewal_reminder_days)).toBe(60);
    expect(contract.rows[0].renewal_status).toBe("not_due");
    expect(contract.rows[0].auto_renew).toBe(false);
    expect(Number(contract.rows[0].created_by)).toBe(userId);

    // start_date should be today (UTC) and end_date ~365 days later.
    const start = new Date(contract.rows[0].start_date as Date);
    const end = new Date(contract.rows[0].end_date as Date);
    const spanDays = Math.round(
      (end.getTime() - start.getTime()) / (24 * 60 * 60 * 1000),
    );
    expect(spanDays).toBeGreaterThanOrEqual(364);
    expect(spanDays).toBeLessThanOrEqual(366);
  });

  it("rejects a second accept and does not create a duplicate contract", async () => {
    const proposalId = await insertProposal({ total: "100000.00", status: "sent" });
    const first = await acceptProposal(actor, proposalId);

    const contractsBefore = await pool.query(
      `SELECT COUNT(*)::int AS c FROM crm_contracts WHERE proposal_id = $1`,
      [proposalId],
    );
    expect(contractsBefore.rows[0].c).toBe(1);

    await expect(acceptProposal(actor, proposalId)).rejects.toThrow(/already accepted/i);

    const contractsAfter = await pool.query(
      `SELECT COUNT(*)::int AS c FROM crm_contracts WHERE proposal_id = $1`,
      [proposalId],
    );
    expect(contractsAfter.rows[0].c).toBe(1);

    // The original contract id should still be the one we created on the
    // first accept.
    const stillThere = await pool.query(
      `SELECT id FROM crm_contracts WHERE proposal_id = $1`,
      [proposalId],
    );
    expect(Number(stillThere.rows[0].id)).toBe(first.contractId);
  });

  it("refuses to accept a proposal owned by another tenant", async () => {
    const proposalId = await insertProposal({ total: "75000.00", status: "sent" });
    const foreignActor: CrmActor = {
      userId,
      orgId: orgId + 999_999,
      role: "org_admin",
      branchId: null,
    };

    await expect(acceptProposal(foreignActor, proposalId)).rejects.toThrow(/not found/i);

    const prop = await pool.query(
      `SELECT proposal_status FROM crm_proposals WHERE id = $1`,
      [proposalId],
    );
    expect(prop.rows[0].proposal_status).toBe("sent");

    const contracts = await pool.query(
      `SELECT COUNT(*)::int AS c FROM crm_contracts WHERE proposal_id = $1`,
      [proposalId],
    );
    expect(contracts.rows[0].c).toBe(0);
  });
});
