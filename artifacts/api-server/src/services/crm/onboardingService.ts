/**
 * Onboarding Service (Spec Part 4 — onboardings)
 *
 * Side effects implemented:
 *   - createOnboarding generates ONB-YYYY-NNNNN and seeds a small canonical
 *     phase template (kickoff / discovery / data-migration / training /
 *     go-live / handover). Caller can edit/extend per-org.
 *   - createHmisOrgForOnboarding calls hmisAdapter.createHmisOrg and stamps
 *     hmis_org_id + hmis_org_created_at on the onboarding + the linked
 *     account. Per Rule 0, this is the ONLY CRM service that touches HMIS
 *     org provisioning, and it goes through the adapter.
 */
import { and, eq } from "drizzle-orm";
import {
  db,
  crmOnboardingsTable,
  crmOnboardingTasksTable,
  crmAccountsTable,
} from "@workspace/db";
import type { CrmActor } from "./types";
import { branchVisibilityClause, generateNumber, NUMBER_PREFIXES } from "./crmUtils";
import { createHmisOrg } from "./hmisAdapter";

export interface CreateOnboardingInput {
  accountId: number;
  dealId?: number | null;
  primaryContactId?: number | null;
  kickoffDate?: string | null;
  targetGoliveDate?: string | null;
  slaDays?: number;
  assignedTo?: number | null;
}

const DEFAULT_TASK_TEMPLATE: Array<{
  phase: string;
  taskTitle: string;
  isMandatory?: boolean;
}> = [
  { phase: "kickoff", taskTitle: "Schedule kickoff call" },
  { phase: "kickoff", taskTitle: "Share project plan" },
  { phase: "discovery", taskTitle: "Document workflows" },
  { phase: "discovery", taskTitle: "Identify integrations" },
  { phase: "data_migration", taskTitle: "Export legacy data" },
  { phase: "data_migration", taskTitle: "Map and load data into HMIS" },
  { phase: "training", taskTitle: "Train admin users" },
  { phase: "training", taskTitle: "Train end users" },
  { phase: "go_live", taskTitle: "Go-live readiness check" },
  { phase: "handover", taskTitle: "Sign-off + handover to support" },
];

export async function createOnboarding(
  actor: CrmActor,
  input: CreateOnboardingInput,
): Promise<{ id: number; onboardingNumber: string }> {
  const onboardingNumber = await generateNumber(
    NUMBER_PREFIXES.onboarding,
    actor.orgId,
    crmOnboardingsTable,
    crmOnboardingsTable.onboardingNumber,
    crmOnboardingsTable.orgId,
  );

  return await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(crmOnboardingsTable)
      .values({
        orgId: actor.orgId,
        branchId: actor.branchId ?? null,
        onboardingNumber,
        accountId: input.accountId,
        dealId: input.dealId ?? null,
        primaryContactId: input.primaryContactId ?? null,
        onboardingStatus: "not_started",
        currentPhase: "kickoff",
        overallProgressPct: 0,
        kickoffDate: input.kickoffDate ?? null,
        targetGoliveDate: input.targetGoliveDate ?? null,
        slaDays: input.slaDays ?? 30,
        assignedTo: input.assignedTo ?? actor.userId,
        createdBy: actor.userId,
      })
      .returning({ id: crmOnboardingsTable.id });
    if (!row) throw new Error("Failed to insert crm_onboardings row");

    await tx.insert(crmOnboardingTasksTable).values(
      DEFAULT_TASK_TEMPLATE.map((t, i) => ({
        onboardingId: row.id,
        orgId: actor.orgId,
        phase: t.phase,
        taskTitle: t.taskTitle,
        isMandatory: t.isMandatory ?? true,
        displayOrder: i + 1,
        status: "pending",
      })),
    );
    return { id: row.id, onboardingNumber };
  });
}

export interface CreateHmisOrgResult {
  onboardingId: number;
  hmisOrgId: number;
}

export async function createHmisOrgForOnboarding(
  actor: CrmActor,
  onboardingId: number,
): Promise<CreateHmisOrgResult> {
  const onbVisibility = branchVisibilityClause(actor, {
    branchId: crmOnboardingsTable.branchId,
  });
  const [onb] = await db
    .select()
    .from(crmOnboardingsTable)
    .where(
      and(
        eq(crmOnboardingsTable.id, onboardingId),
        eq(crmOnboardingsTable.orgId, actor.orgId),
        ...(onbVisibility ? [onbVisibility] : []),
      ),
    )
    .limit(1);
  if (!onb) throw new Error(`Onboarding ${onboardingId} not found`);
  if (onb.hmisOrgId) {
    throw new Error(
      `Onboarding ${onboardingId} already linked to HMIS org ${onb.hmisOrgId}`,
    );
  }

  const [acc] = await db
    .select({ id: crmAccountsTable.id, accountName: crmAccountsTable.accountName })
    .from(crmAccountsTable)
    .where(eq(crmAccountsTable.id, onb.accountId))
    .limit(1);
  if (!acc) throw new Error(`Account ${onb.accountId} not found`);

  const provisioned = await createHmisOrg({ orgName: acc.accountName });
  if (!provisioned.hmisOrgId) {
    throw new Error(
      `HMIS org provisioning failed: ${provisioned.error ?? "unknown error"}`,
    );
  }

  await db.transaction(async (tx) => {
    await tx
      .update(crmOnboardingsTable)
      .set({
        hmisOrgId: provisioned.hmisOrgId,
        hmisOrgCreated: true,
        hmisOrgCreatedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(crmOnboardingsTable.id, onboardingId));
    await tx
      .update(crmAccountsTable)
      .set({ hmisOrgId: provisioned.hmisOrgId, updatedAt: new Date() })
      .where(eq(crmAccountsTable.id, acc.id));
  });

  return { onboardingId, hmisOrgId: provisioned.hmisOrgId };
}

export async function listOnboardingTasks(
  actor: CrmActor,
  onboardingId: number,
): Promise<Array<typeof crmOnboardingTasksTable.$inferSelect>> {
  // Tenancy guard: ensure the parent onboarding is visible to this actor
  // (org + branch) before returning its tasks. crm_onboarding_tasks itself
  // has no branchId column — branch isolation is enforced via the parent.
  const onbVisibility = branchVisibilityClause(actor, {
    branchId: crmOnboardingsTable.branchId,
  });
  const [onb] = await db
    .select({ id: crmOnboardingsTable.id })
    .from(crmOnboardingsTable)
    .where(
      and(
        eq(crmOnboardingsTable.id, onboardingId),
        eq(crmOnboardingsTable.orgId, actor.orgId),
        ...(onbVisibility ? [onbVisibility] : []),
      ),
    )
    .limit(1);
  if (!onb) return [];
  return await db
    .select()
    .from(crmOnboardingTasksTable)
    .where(
      and(
        eq(crmOnboardingTasksTable.onboardingId, onboardingId),
        eq(crmOnboardingTasksTable.orgId, actor.orgId),
      ),
    );
}

export async function listOnboardings(
  actor: CrmActor,
  opts: { limit?: number } = {},
): Promise<Array<typeof crmOnboardingsTable.$inferSelect>> {
  const visibility = branchVisibilityClause(actor, {
    branchId: crmOnboardingsTable.branchId,
  });
  return await db
    .select()
    .from(crmOnboardingsTable)
    .where(
      and(
        eq(crmOnboardingsTable.orgId, actor.orgId),
        ...(visibility ? [visibility] : []),
      ),
    )
    .limit(opts.limit ?? 50);
}

export async function getOnboarding(
  actor: CrmActor,
  id: number,
): Promise<typeof crmOnboardingsTable.$inferSelect | null> {
  const visibility = branchVisibilityClause(actor, {
    branchId: crmOnboardingsTable.branchId,
  });
  const rows = await db
    .select()
    .from(crmOnboardingsTable)
    .where(
      and(
        eq(crmOnboardingsTable.id, id),
        eq(crmOnboardingsTable.orgId, actor.orgId),
        ...(visibility ? [visibility] : []),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function updateOnboardingTaskStatus(
  actor: CrmActor,
  taskId: number,
  status: string,
): Promise<{ updated: number }> {
  // Resolve parent onboarding to enforce branch+org guard before updating.
  const [task] = await db
    .select({ id: crmOnboardingTasksTable.id, onboardingId: crmOnboardingTasksTable.onboardingId })
    .from(crmOnboardingTasksTable)
    .where(
      and(
        eq(crmOnboardingTasksTable.id, taskId),
        eq(crmOnboardingTasksTable.orgId, actor.orgId),
      ),
    )
    .limit(1);
  if (!task) return { updated: 0 };
  const onbVisibility = branchVisibilityClause(actor, {
    branchId: crmOnboardingsTable.branchId,
  });
  const [onb] = await db
    .select({ id: crmOnboardingsTable.id })
    .from(crmOnboardingsTable)
    .where(
      and(
        eq(crmOnboardingsTable.id, task.onboardingId),
        eq(crmOnboardingsTable.orgId, actor.orgId),
        ...(onbVisibility ? [onbVisibility] : []),
      ),
    )
    .limit(1);
  if (!onb) return { updated: 0 };
  const res = await db
    .update(crmOnboardingTasksTable)
    .set({ status })
    .where(eq(crmOnboardingTasksTable.id, taskId))
    .returning({ id: crmOnboardingTasksTable.id });
  return { updated: res.length };
}
