/**
 * Deal Service (Spec Part 4 — deals)
 *
 * Side effects implemented:
 *   - changeDealStage:
 *       1. Recomputes weighted_value = deal_value * stage.probabilityPct / 100
 *       2. Inserts a row into crm_deal_stage_history with from/to/days_in_prev
 *       3. If the new stage has autoCreateTask=true, inserts a crm_tasks row
 *       4. Updates last_activity_date so the stale-deal scheduler stays accurate
 *   - markDealWon / markDealLost set deal_status + actual_close_date.
 *   - createDeal generates DEAL-YYYY-NNNNN and seeds weighted_value.
 *
 * The whole stage change runs in a Drizzle transaction so a failure in any
 * step rolls back history + auto-task + deal update together.
 */
import { and, desc, eq, isNull } from "drizzle-orm";
import {
  db,
  crmDealsTable,
  crmDealStageHistoryTable,
  crmPipelinesTable,
  crmPipelineStagesTable,
  crmTasksTable,
} from "@workspace/db";
import type { CrmActor } from "./types";
import { isHqRole } from "./types";
import {
  generateNumber,
  calcWeightedValue,
  NUMBER_PREFIXES,
  branchVisibilityClause,
} from "./crmUtils";
import { predictDealWin } from "./crmAiService";

export interface CreateDealInput {
  accountId: number;
  pipelineId: number;
  stageId: number;
  dealName: string;
  dealValue?: number | string | null;
  primaryContactId?: number | null;
  productInterest?: string | null;
  expectedCloseDate?: string | null; // YYYY-MM-DD
  assignedTo?: number | null;
  visibility?: "branch" | "org" | "shared" | null;
}

export async function createDeal(
  actor: CrmActor,
  input: CreateDealInput,
): Promise<{ id: number; dealNumber: string }> {
  // Tenancy + integrity guard: validate that the chosen pipeline belongs to
  // the actor's org AND that the chosen stage belongs to that exact pipeline
  // (not just any same-id stage in some other org / pipeline).
  const [pipeline] = await db
    .select({ id: crmPipelinesTable.id })
    .from(crmPipelinesTable)
    .where(
      and(
        eq(crmPipelinesTable.id, input.pipelineId),
        eq(crmPipelinesTable.orgId, actor.orgId),
      ),
    )
    .limit(1);
  if (!pipeline) {
    throw new Error(
      `Pipeline ${input.pipelineId} not found in org ${actor.orgId}`,
    );
  }
  const [stage] = await db
    .select({
      prob: crmPipelineStagesTable.probabilityPct,
      pipelineId: crmPipelineStagesTable.pipelineId,
    })
    .from(crmPipelineStagesTable)
    .where(
      and(
        eq(crmPipelineStagesTable.id, input.stageId),
        eq(crmPipelineStagesTable.orgId, actor.orgId),
      ),
    )
    .limit(1);
  if (!stage) {
    throw new Error(
      `Stage ${input.stageId} not found in org ${actor.orgId}`,
    );
  }
  if (stage.pipelineId !== input.pipelineId) {
    throw new Error(
      `Stage ${input.stageId} does not belong to pipeline ${input.pipelineId}`,
    );
  }
  const probabilityPct = stage.prob ?? 0;
  const dealValue =
    input.dealValue === null || input.dealValue === undefined
      ? null
      : String(input.dealValue);
  const weighted = calcWeightedValue(dealValue, probabilityPct);

  const dealNumber = await generateNumber(
    NUMBER_PREFIXES.deal,
    actor.orgId,
    crmDealsTable,
    crmDealsTable.dealNumber,
    crmDealsTable.orgId,
  );

  const [row] = await db
    .insert(crmDealsTable)
    .values({
      orgId: actor.orgId,
      branchId: actor.branchId ?? null,
      visibility: input.visibility ?? "branch",
      dealNumber,
      accountId: input.accountId,
      pipelineId: input.pipelineId,
      stageId: input.stageId,
      primaryContactId: input.primaryContactId ?? null,
      dealName: input.dealName,
      productInterest: input.productInterest ?? null,
      dealValue,
      probabilityPct,
      weightedValue: weighted,
      expectedCloseDate: input.expectedCloseDate ?? null,
      assignedTo: input.assignedTo ?? actor.userId,
      lastActivityDate: new Date(),
      createdBy: actor.userId,
      updatedBy: actor.userId,
    })
    .returning({ id: crmDealsTable.id, dealNumber: crmDealsTable.dealNumber });
  if (!row) throw new Error("Failed to insert crm_deals row");
  return { id: row.id, dealNumber: row.dealNumber ?? dealNumber };
}

export interface ChangeStageInput {
  toStageId: number;
  reason?: string | null;
}

export interface ChangeStageResult {
  dealId: number;
  fromStageId: number;
  toStageId: number;
  newProbabilityPct: number;
  newWeightedValue: string | null;
  historyId: number;
  autoTaskId: number | null;
}

export async function changeDealStage(
  actor: CrmActor,
  dealId: number,
  input: ChangeStageInput,
): Promise<ChangeStageResult> {
  const result = await db.transaction(async (tx) => {
    const dealVisibility = branchVisibilityClause(actor, {
      branchId: crmDealsTable.branchId,
      visibility: crmDealsTable.visibility,
      assignedTo: crmDealsTable.assignedTo,
    });
    const [deal] = await tx
      .select()
      .from(crmDealsTable)
      .where(
        and(
          eq(crmDealsTable.id, dealId),
          eq(crmDealsTable.orgId, actor.orgId),
          isNull(crmDealsTable.deletedAt),
          ...(dealVisibility ? [dealVisibility] : []),
        ),
      )
      .limit(1);
    if (!deal) throw new Error(`Deal ${dealId} not found in org ${actor.orgId}`);
    if (deal.stageId === input.toStageId) {
      throw new Error(`Deal ${dealId} is already in stage ${input.toStageId}`);
    }

    // Org-scoped stage lookup so a non-HQ user (or a malicious caller) can
    // never reference another tenant's stage row even if the pipeline FK
    // happens to align numerically.
    const [toStage] = await tx
      .select()
      .from(crmPipelineStagesTable)
      .where(
        and(
          eq(crmPipelineStagesTable.id, input.toStageId),
          eq(crmPipelineStagesTable.orgId, actor.orgId),
        ),
      )
      .limit(1);
    if (!toStage) {
      throw new Error(
        `Pipeline stage ${input.toStageId} not found in org ${actor.orgId}`,
      );
    }
    if (toStage.pipelineId !== deal.pipelineId) {
      throw new Error(
        `Stage ${input.toStageId} belongs to pipeline ${toStage.pipelineId}, deal is on pipeline ${deal.pipelineId}`,
      );
    }

    // Compute days in previous stage from the most recent history row, or
    // fall back to the deal's created_at if there is no history yet.
    const [lastHistory] = await tx
      .select({ changedAt: crmDealStageHistoryTable.changedAt })
      .from(crmDealStageHistoryTable)
      .where(eq(crmDealStageHistoryTable.dealId, dealId))
      .orderBy(desc(crmDealStageHistoryTable.changedAt))
      .limit(1);
    const previousChangeAt =
      lastHistory?.changedAt ?? deal.createdAt ?? new Date();
    const daysInPrev = Math.max(
      0,
      Math.floor(
        (Date.now() - new Date(previousChangeAt).getTime()) /
          (24 * 60 * 60 * 1000),
      ),
    );

    const probabilityPct = toStage.probabilityPct ?? 0;
    const newWeighted = calcWeightedValue(deal.dealValue, probabilityPct);

    await tx
      .update(crmDealsTable)
      .set({
        stageId: input.toStageId,
        probabilityPct,
        weightedValue: newWeighted,
        lastActivityDate: new Date(),
        updatedBy: actor.userId,
        updatedAt: new Date(),
      })
      .where(eq(crmDealsTable.id, dealId));

    const [hist] = await tx
      .insert(crmDealStageHistoryTable)
      .values({
        dealId,
        orgId: actor.orgId,
        fromStageId: deal.stageId,
        toStageId: input.toStageId,
        changedBy: actor.userId,
        daysInPrevStage: daysInPrev,
        reason: input.reason ?? null,
      })
      .returning({ id: crmDealStageHistoryTable.id });
    if (!hist) throw new Error("Failed to insert stage-history row");

    let autoTaskId: number | null = null;
    if (toStage.autoCreateTask) {
      const dueDate = new Date(
        Date.now() + (toStage.autoTaskDueDays ?? 3) * 24 * 60 * 60 * 1000,
      );
      const [task] = await tx
        .insert(crmTasksTable)
        .values({
          orgId: actor.orgId,
          branchId: deal.branchId ?? null,
          accountId: deal.accountId,
          dealId: dealId,
          taskTitle: toStage.autoTaskTitle ?? `Follow up: ${toStage.stageName}`,
          taskType: "follow_up",
          priority: "medium",
          status: "pending",
          dueDate,
          assignedTo: deal.assignedTo ?? actor.userId,
          createdBy: actor.userId,
        })
        .returning({ id: crmTasksTable.id });
      autoTaskId = task?.id ?? null;
    }

    return {
      dealId,
      fromStageId: deal.stageId,
      toStageId: input.toStageId,
      newProbabilityPct: probabilityPct,
      newWeightedValue: newWeighted,
      historyId: hist.id,
      autoTaskId,
      _aiInput: {
        dealId,
        stageProbabilityPct: probabilityPct,
        daysInCurrentStage: 0,
        lastActivityDaysAgo: 0,
        hasCompetitor: false,
      },
      _branchId: deal.branchId,
    };
  });

  // Fire-and-forget AI re-analysis (Spec Rule 4 — must never block writes).
  // Errors are swallowed; the AI service has its own logging + fallback.
  void predictDealWin(result._aiInput, {
    orgId: actor.orgId,
    userId: actor.userId,
    entityType: "deal",
    entityId: dealId,
  }).catch((err: unknown) => {
    // eslint-disable-next-line no-console
    console.warn(
      `[CRM Deal] post-stage AI re-analysis failed for deal ${dealId}:`,
      err instanceof Error ? err.message : String(err),
    );
  });

  return {
    dealId: result.dealId,
    fromStageId: result.fromStageId,
    toStageId: result.toStageId,
    newProbabilityPct: result.newProbabilityPct,
    newWeightedValue: result.newWeightedValue,
    historyId: result.historyId,
    autoTaskId: result.autoTaskId,
  };
}

export async function markDealWon(
  actor: CrmActor,
  dealId: number,
  reason?: string,
): Promise<{ updated: number }> {
  const today = new Date().toISOString().slice(0, 10);
  const visibility = branchVisibilityClause(actor, {
    branchId: crmDealsTable.branchId,
    visibility: crmDealsTable.visibility,
    assignedTo: crmDealsTable.assignedTo,
  });
  const res = await db
    .update(crmDealsTable)
    .set({
      dealStatus: "won",
      wonReason: reason ?? null,
      actualCloseDate: today,
      probabilityPct: 100,
      updatedBy: actor.userId,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(crmDealsTable.id, dealId),
        eq(crmDealsTable.orgId, actor.orgId),
        ...(visibility ? [visibility] : []),
      ),
    )
    .returning({ id: crmDealsTable.id });
  return { updated: res.length };
}

export async function markDealLost(
  actor: CrmActor,
  dealId: number,
  reason?: string,
  competitor?: string,
): Promise<{ updated: number }> {
  const today = new Date().toISOString().slice(0, 10);
  const visibility = branchVisibilityClause(actor, {
    branchId: crmDealsTable.branchId,
    visibility: crmDealsTable.visibility,
    assignedTo: crmDealsTable.assignedTo,
  });
  const res = await db
    .update(crmDealsTable)
    .set({
      dealStatus: "lost",
      lostReason: reason ?? null,
      lostToCompetitor: competitor ?? null,
      actualCloseDate: today,
      probabilityPct: 0,
      weightedValue: "0.00",
      updatedBy: actor.userId,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(crmDealsTable.id, dealId),
        eq(crmDealsTable.orgId, actor.orgId),
        ...(visibility ? [visibility] : []),
      ),
    )
    .returning({ id: crmDealsTable.id });
  return { updated: res.length };
}

export async function getDeal(
  actor: CrmActor,
  id: number,
): Promise<typeof crmDealsTable.$inferSelect | null> {
  const visibility = branchVisibilityClause(actor, {
    branchId: crmDealsTable.branchId,
    visibility: crmDealsTable.visibility,
    assignedTo: crmDealsTable.assignedTo,
  });
  const rows = await db
    .select()
    .from(crmDealsTable)
    .where(
      and(
        eq(crmDealsTable.id, id),
        eq(crmDealsTable.orgId, actor.orgId),
        isNull(crmDealsTable.deletedAt),
        ...(visibility ? [visibility] : []),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}
