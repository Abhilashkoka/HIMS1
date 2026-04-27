import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";

import { changeDealStage } from "../services/crm/dealService";
import type { CrmActor } from "../services/crm/types";

/**
 * Integration tests for `changeDealStage` against a real Postgres database.
 *
 * The unit tests in `crm-deal-stage-change.test.ts` use an in-memory mock of
 * `@workspace/db`, which means the Drizzle transaction wrapper, the
 * `pg_advisory_xact_lock` SQL inside `generateNumber`, and rollback semantics
 * are never actually exercised.
 *
 * This suite seeds a self-contained tenant (org + branch + user + pipeline +
 * account + deal) directly in Postgres and then drives `changeDealStage`,
 * asserting:
 *
 *   1. Happy path — deal row is updated, history is inserted, an auto-task is
 *      spawned when the destination stage opts in, all in one transaction.
 *   2. Cross-pipeline guard — moving a deal to a stage owned by another
 *      pipeline throws and rolls back any partial writes (no history, no
 *      auto-task, deal stage unchanged).
 *   3. Cross-tenant guard — an actor in a different org can't observe or
 *      mutate this org's deal even by id.
 */

const TAG = `__crmdsc_${process.pid}`;
const SHORT = `dsc${process.pid}`.slice(0, 20);

let orgId = 0;
let branchId = 0;
let userId = 0;
let pipelineId = 0;
let stageNewId = 0;
let stageQualId = 0;
let stageProposalId = 0;
let stageOtherPipelineId = 0;
let accountId = 0;
let actor: CrmActor;

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

beforeAll(async () => {
  const o = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-org`}, ${SHORT}, true) RETURNING id
  `);
  orgId = Number((o.rows[0] as any).id);

  const b = await exec(sql`
    INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
    VALUES (${orgId}, ${`${TAG}-br`}, ${`${TAG} branch`}, 'branch', true)
    RETURNING id
  `);
  branchId = Number((b.rows[0] as any).id);

  const u = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${orgId}, ${`${TAG}-u`}, 'x', 'CRM Tester', 'org_admin', ${branchId}, true)
    RETURNING id
  `);
  userId = Number((u.rows[0] as any).id);

  // Pipeline + 3 stages on the actor's pipeline, plus 1 stage on a foreign
  // pipeline so we can hit the cross-pipeline rejection path.
  const p = await exec(sql`
    INSERT INTO crm_pipelines (org_id, branch_id, pipeline_name, pipeline_type, is_default, is_active)
    VALUES (${orgId}, ${branchId}, ${`${TAG}-pipe`}, 'sales', true, true)
    RETURNING id
  `);
  pipelineId = Number((p.rows[0] as any).id);

  const s1 = await exec(sql`
    INSERT INTO crm_pipeline_stages (pipeline_id, org_id, stage_name, stage_key, probability_pct, display_order)
    VALUES (${pipelineId}, ${orgId}, 'New', 'new', 10, 1) RETURNING id
  `);
  stageNewId = Number((s1.rows[0] as any).id);
  const s2 = await exec(sql`
    INSERT INTO crm_pipeline_stages (pipeline_id, org_id, stage_name, stage_key, probability_pct, display_order)
    VALUES (${pipelineId}, ${orgId}, 'Qualified', 'qual', 40, 2) RETURNING id
  `);
  stageQualId = Number((s2.rows[0] as any).id);
  const s3 = await exec(sql`
    INSERT INTO crm_pipeline_stages
      (pipeline_id, org_id, stage_name, stage_key, probability_pct, display_order,
       auto_create_task, auto_task_title, auto_task_due_days)
    VALUES (${pipelineId}, ${orgId}, 'Proposal', 'prop', 70, 3, true, 'Follow up on proposal', 5)
    RETURNING id
  `);
  stageProposalId = Number((s3.rows[0] as any).id);

  const otherP = await exec(sql`
    INSERT INTO crm_pipelines (org_id, branch_id, pipeline_name, pipeline_type, is_active)
    VALUES (${orgId}, ${branchId}, ${`${TAG}-other`}, 'service', true)
    RETURNING id
  `);
  const otherPipelineId = Number((otherP.rows[0] as any).id);
  const sOther = await exec(sql`
    INSERT INTO crm_pipeline_stages (pipeline_id, org_id, stage_name, stage_key, probability_pct, display_order)
    VALUES (${otherPipelineId}, ${orgId}, 'Other-Discovery', 'other-disc', 25, 1)
    RETURNING id
  `);
  stageOtherPipelineId = Number((sOther.rows[0] as any).id);

  const acc = await exec(sql`
    INSERT INTO crm_accounts (org_id, branch_id, account_name, assigned_to, created_by, updated_by)
    VALUES (${orgId}, ${branchId}, ${`${TAG}-acct`}, ${userId}, ${userId}, ${userId})
    RETURNING id
  `);
  accountId = Number((acc.rows[0] as any).id);

  actor = { userId, orgId, role: "org_admin", branchId };
});

afterAll(async () => {
  // Tear down in dependency order. Anything else this test might create via
  // service calls is also keyed on the seeded org, so org-scoped DELETEs are
  // sufficient and safe.
  await pool.query(`DELETE FROM crm_tasks WHERE org_id = $1`, [orgId]);
  await pool.query(`DELETE FROM crm_deal_stage_history WHERE org_id = $1`, [orgId]);
  await pool.query(`DELETE FROM crm_ai_logs WHERE org_id = $1`, [orgId]);
  await pool.query(`DELETE FROM crm_deals WHERE org_id = $1`, [orgId]);
  await pool.query(`DELETE FROM crm_pipeline_stages WHERE org_id = $1`, [orgId]);
  await pool.query(`DELETE FROM crm_pipelines WHERE org_id = $1`, [orgId]);
  await pool.query(`DELETE FROM crm_accounts WHERE org_id = $1`, [orgId]);
  await pool.query(`DELETE FROM auth_users WHERE id = $1`, [userId]);
  await pool.query(`DELETE FROM auth_branches WHERE id = $1`, [branchId]);
  await pool.query(`DELETE FROM auth_organizations WHERE id = $1`, [orgId]);
});

async function insertDeal(opts: { stageId: number; value: string }): Promise<number> {
  const r = await exec(sql`
    INSERT INTO crm_deals
      (org_id, branch_id, deal_number, account_id, pipeline_id, stage_id,
       deal_name, deal_value, probability_pct, weighted_value,
       assigned_to, last_activity_date, created_by, updated_by)
    VALUES
      (${orgId}, ${branchId}, ${`DEAL-TEST-${TAG}-${Math.random().toString(36).slice(2, 8)}`},
       ${accountId}, ${pipelineId}, ${opts.stageId},
       'Integration deal', ${opts.value}, 10, ${(Number(opts.value) * 0.1).toFixed(2)},
       ${userId}, now() - interval '3 days', ${userId}, ${userId})
    RETURNING id
  `);
  return Number((r.rows[0] as any).id);
}

describe("changeDealStage integration (real Postgres)", () => {
  it("commits the deal update, history insert, and auto-task in one transaction", async () => {
    const dealId = await insertDeal({ stageId: stageNewId, value: "200000" });

    const result = await changeDealStage(actor, dealId, {
      toStageId: stageProposalId,
      reason: "after demo call",
    });

    expect(result.dealId).toBe(dealId);
    expect(result.fromStageId).toBe(stageNewId);
    expect(result.toStageId).toBe(stageProposalId);
    expect(result.newProbabilityPct).toBe(70);
    expect(result.newWeightedValue).toBe("140000.00");
    expect(result.historyId).toBeGreaterThan(0);
    expect(result.autoTaskId).toBeGreaterThan(0);

    const dealRow = await pool.query(
      `SELECT stage_id, probability_pct, weighted_value FROM crm_deals WHERE id = $1`,
      [dealId],
    );
    expect(Number(dealRow.rows[0].stage_id)).toBe(stageProposalId);
    expect(Number(dealRow.rows[0].probability_pct)).toBe(70);
    expect(Number(dealRow.rows[0].weighted_value)).toBe(140000);

    const histRow = await pool.query(
      `SELECT from_stage_id, to_stage_id, changed_by, reason, days_in_prev_stage
         FROM crm_deal_stage_history WHERE id = $1`,
      [result.historyId],
    );
    expect(Number(histRow.rows[0].from_stage_id)).toBe(stageNewId);
    expect(Number(histRow.rows[0].to_stage_id)).toBe(stageProposalId);
    expect(Number(histRow.rows[0].changed_by)).toBe(userId);
    expect(histRow.rows[0].reason).toBe("after demo call");
    expect(Number(histRow.rows[0].days_in_prev_stage)).toBeGreaterThanOrEqual(0);

    const taskRow = await pool.query(
      `SELECT task_title, task_type, deal_id, account_id, assigned_to, status
         FROM crm_tasks WHERE id = $1`,
      [result.autoTaskId],
    );
    expect(taskRow.rows[0].task_title).toBe("Follow up on proposal");
    expect(taskRow.rows[0].task_type).toBe("follow_up");
    expect(Number(taskRow.rows[0].deal_id)).toBe(dealId);
    expect(Number(taskRow.rows[0].account_id)).toBe(accountId);
    expect(Number(taskRow.rows[0].assigned_to)).toBe(userId);
    expect(taskRow.rows[0].status).toBe("pending");
  });

  it("does not create an auto-task when the destination stage opts out", async () => {
    const dealId = await insertDeal({ stageId: stageNewId, value: "100000" });

    const tasksBefore = await pool.query(
      `SELECT COUNT(*)::int AS c FROM crm_tasks WHERE deal_id = $1`,
      [dealId],
    );
    expect(tasksBefore.rows[0].c).toBe(0);

    const result = await changeDealStage(actor, dealId, { toStageId: stageQualId });
    expect(result.autoTaskId).toBeNull();
    expect(result.newProbabilityPct).toBe(40);
    expect(result.newWeightedValue).toBe("40000.00");

    const tasksAfter = await pool.query(
      `SELECT COUNT(*)::int AS c FROM crm_tasks WHERE deal_id = $1`,
      [dealId],
    );
    expect(tasksAfter.rows[0].c).toBe(0);

    const hist = await pool.query(
      `SELECT COUNT(*)::int AS c FROM crm_deal_stage_history WHERE deal_id = $1`,
      [dealId],
    );
    expect(hist.rows[0].c).toBe(1);
  });

  it("rolls back the deal update and history when the destination stage belongs to another pipeline", async () => {
    const dealId = await insertDeal({ stageId: stageNewId, value: "300000" });

    await expect(
      changeDealStage(actor, dealId, { toStageId: stageOtherPipelineId }),
    ).rejects.toThrow(/belongs to pipeline|different pipeline/);

    const dealRow = await pool.query(
      `SELECT stage_id, probability_pct FROM crm_deals WHERE id = $1`,
      [dealId],
    );
    expect(Number(dealRow.rows[0].stage_id)).toBe(stageNewId);
    expect(Number(dealRow.rows[0].probability_pct)).toBe(10);

    const hist = await pool.query(
      `SELECT COUNT(*)::int AS c FROM crm_deal_stage_history WHERE deal_id = $1`,
      [dealId],
    );
    expect(hist.rows[0].c).toBe(0);

    const tasks = await pool.query(
      `SELECT COUNT(*)::int AS c FROM crm_tasks WHERE deal_id = $1`,
      [dealId],
    );
    expect(tasks.rows[0].c).toBe(0);
  });

  it("refuses to mutate a deal owned by another tenant", async () => {
    const dealId = await insertDeal({ stageId: stageNewId, value: "50000" });
    const foreignActor: CrmActor = {
      userId: userId,
      orgId: orgId + 999_999, // an org id that cannot exist
      role: "org_admin",
      branchId: null,
    };

    await expect(
      changeDealStage(foreignActor, dealId, { toStageId: stageQualId }),
    ).rejects.toThrow(/not found/i);

    const dealRow = await pool.query(
      `SELECT stage_id FROM crm_deals WHERE id = $1`,
      [dealId],
    );
    expect(Number(dealRow.rows[0].stage_id)).toBe(stageNewId);
  });
});
