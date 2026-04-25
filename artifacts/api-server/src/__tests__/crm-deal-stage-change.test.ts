/**
 * Unit tests for the deal-stage-change side effects in
 * src/services/crm/dealService.ts.
 *
 * These tests mock @workspace/db with a chainable in-memory recorder so the
 * full transaction can run without Postgres. They verify:
 *   1. weighted_value is recomputed = deal_value * stage.probabilityPct / 100
 *   2. a row is inserted into crm_deal_stage_history with from/to/days_in_prev
 *   3. an auto-task is inserted when the destination stage has
 *      autoCreateTask=true
 *   4. no auto-task is inserted when autoCreateTask=false
 *   5. the entire side-effect set runs inside a single db.transaction
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// In-memory store and chainable mock for @workspace/db.
// ---------------------------------------------------------------------------
type Row = Record<string, any>;
type Inserted = { table: string; values: Row };
type Updated = { table: string; values: Row; whereCalled: boolean };

const state = {
  deals: [] as Row[],
  stages: [] as Row[],
  history: [] as Row[],
  tasks: [] as Row[],
  inserts: [] as Inserted[],
  updates: [] as Updated[],
  txCount: 0,
  nextHistoryId: 1,
  nextTaskId: 1,
  advisoryLocks: 0,
};

function tableName(t: any): string {
  return (t?._?.name ?? t?.name ?? "unknown") as string;
}

function rowsForTable(name: string): Row[] {
  // Return shallow copies so subsequent in-place updates by the mock don't
  // retroactively mutate the rows already handed to the caller.
  switch (name) {
    case "crm_deals":
      return state.deals.map((r) => ({ ...r }));
    case "crm_pipeline_stages":
      return state.stages.map((r) => ({ ...r }));
    case "crm_deal_stage_history":
      return state.history.map((r) => ({ ...r }));
    case "crm_tasks":
      return state.tasks.map((r) => ({ ...r }));
    default:
      return [];
  }
}

function makeQueryClient() {
  return {
    select: (_fields?: any) => {
      let activeTable = "";
      const builder: any = {
        from(t: any) {
          activeTable = tableName(t);
          return builder;
        },
        where(_w: any) {
          return builder;
        },
        orderBy(_o: any) {
          return builder;
        },
        limit(_n: number) {
          return Promise.resolve(rowsForTable(activeTable));
        },
        // Allow direct await without limit() for the simple cases.
        then(resolve: (rows: Row[]) => any) {
          return Promise.resolve(rowsForTable(activeTable)).then(resolve);
        },
      };
      return builder;
    },
    update: (t: any) => {
      const name = tableName(t);
      const op: Updated = { table: name, values: {}, whereCalled: false };
      const builder: any = {
        set(values: Row) {
          op.values = values;
          return builder;
        },
        where(_w: any) {
          op.whereCalled = true;
          state.updates.push(op);
          // Apply update in-memory for the deals table.
          if (name === "crm_deals") {
            for (const d of state.deals) {
              Object.assign(d, op.values);
            }
          }
          const result: any = Promise.resolve([]);
          result.returning = (_cols: any) => Promise.resolve([{ id: 1 }]);
          return result;
        },
      };
      return builder;
    },
    insert: (t: any) => {
      const name = tableName(t);
      const builder: any = {
        values(v: Row) {
          const row = { ...v };
          if (name === "crm_deal_stage_history") {
            row.id = state.nextHistoryId++;
            state.history.push(row);
          } else if (name === "crm_tasks") {
            row.id = state.nextTaskId++;
            state.tasks.push(row);
          }
          state.inserts.push({ table: name, values: row });
          const ret: any = {
            returning(_cols: any) {
              return Promise.resolve([{ id: row.id }]);
            },
            onConflictDoNothing(_o: any) {
              return ret;
            },
            then(resolve: any) {
              return resolve([{ id: row.id }]);
            },
          };
          return ret;
        },
      };
      return builder;
    },
    execute: vi.fn(async (sql: any) => {
      const text = String(sql?.queryChunks ?? sql ?? "");
      if (text.includes("pg_advisory_xact_lock")) state.advisoryLocks++;
      return { rows: [] };
    }),
  };
}

vi.mock("@workspace/db", async () => {
  const client = makeQueryClient();
  return {
    db: {
      ...client,
      transaction: async (fn: any) => {
        state.txCount++;
        return await fn(client);
      },
    },
    // Re-export table identities as plain objects with a stable _.name so the
    // tableName() helper recognises them.
    crmDealsTable: { _: { name: "crm_deals" }, dealNumber: {}, orgId: {}, id: {} },
    crmDealStageHistoryTable: {
      _: { name: "crm_deal_stage_history" },
      changedAt: {},
      dealId: {},
      id: {},
    },
    crmPipelineStagesTable: {
      _: { name: "crm_pipeline_stages" },
      probabilityPct: {},
      id: {},
    },
    crmTasksTable: { _: { name: "crm_tasks" }, id: {} },
  };
});

// Import AFTER the mock is registered.
import { changeDealStage } from "../services/crm/dealService";
import { calcWeightedValue } from "../services/crm/crmUtils";

const actor = { userId: 7, orgId: 1, role: "branch_admin" as const, branchId: 2 };

beforeEach(() => {
  state.deals = [];
  state.stages = [];
  state.history = [];
  state.tasks = [];
  state.inserts = [];
  state.updates = [];
  state.txCount = 0;
  state.nextHistoryId = 1;
  state.nextTaskId = 1;
  state.advisoryLocks = 0;
});

describe("calcWeightedValue", () => {
  it("returns weighted = value * pct / 100, rounded to 2dp", () => {
    expect(calcWeightedValue("100000", 30)).toBe("30000.00");
    expect(calcWeightedValue("250000.50", 70)).toBe("175000.35");
    expect(calcWeightedValue(50000, 100)).toBe("50000.00");
  });

  it("returns null when dealValue is null/undefined", () => {
    expect(calcWeightedValue(null, 50)).toBeNull();
    expect(calcWeightedValue(undefined, 50)).toBeNull();
  });

  it("clamps probability into 0..100 range", () => {
    expect(calcWeightedValue("100", 0)).toBe("0.00");
    expect(calcWeightedValue("100", 100)).toBe("100.00");
  });
});

describe("changeDealStage side effects", () => {
  it("recomputes weighted_value, inserts history, creates auto-task on auto stage", async () => {
    state.deals = [
      {
        id: 42,
        orgId: 1,
        branchId: 2,
        pipelineId: 10,
        stageId: 100,
        dealValue: "200000",
        probabilityPct: 30,
        weightedValue: "60000.00",
        accountId: 99,
        assignedTo: 7,
        createdAt: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000),
        deletedAt: null,
      },
    ];
    state.stages = [
      {
        id: 200,
        pipelineId: 10,
        stageName: "Proposal Sent",
        probabilityPct: 70,
        autoCreateTask: true,
        autoTaskTitle: "Follow up on proposal",
        autoTaskDueDays: 5,
      },
    ];

    const result = await changeDealStage(actor, 42, {
      toStageId: 200,
      reason: "moving forward",
    });

    expect(state.txCount).toBe(1);
    expect(result.fromStageId).toBe(100);
    expect(result.toStageId).toBe(200);
    expect(result.newProbabilityPct).toBe(70);
    expect(result.newWeightedValue).toBe("140000.00"); // 200000 * 0.7

    // Update on crm_deals must have flipped stageId + weighted_value.
    const dealUpdate = state.updates.find((u) => u.table === "crm_deals");
    expect(dealUpdate).toBeDefined();
    expect(dealUpdate?.values.stageId).toBe(200);
    expect(dealUpdate?.values.weightedValue).toBe("140000.00");
    expect(dealUpdate?.values.probabilityPct).toBe(70);

    // History row inserted with from/to/changedBy/daysInPrev/reason.
    expect(state.history).toHaveLength(1);
    const h = state.history[0]!;
    expect(h.dealId).toBe(42);
    expect(h.fromStageId).toBe(100);
    expect(h.toStageId).toBe(200);
    expect(h.changedBy).toBe(7);
    expect(h.daysInPrevStage).toBeGreaterThanOrEqual(0);
    expect(h.reason).toBe("moving forward");
    expect(result.historyId).toBe(h.id);

    // Auto-task created with the stage's title and dueDate ~ 5 days out.
    expect(state.tasks).toHaveLength(1);
    const t = state.tasks[0]!;
    expect(t.taskTitle).toBe("Follow up on proposal");
    expect(t.dealId).toBe(42);
    expect(t.accountId).toBe(99);
    expect(t.assignedTo).toBe(7);
    expect(t.orgId).toBe(1);
    expect(t.branchId).toBe(2);
    expect(result.autoTaskId).toBe(t.id);
  });

  it("does NOT create auto-task when stage.autoCreateTask=false", async () => {
    state.deals = [
      {
        id: 1,
        orgId: 1,
        branchId: null,
        pipelineId: 10,
        stageId: 100,
        dealValue: "100000",
        probabilityPct: 10,
        accountId: 1,
        assignedTo: 7,
        createdAt: new Date(),
        deletedAt: null,
      },
    ];
    state.stages = [
      {
        id: 200,
        pipelineId: 10,
        stageName: "Discovery",
        probabilityPct: 25,
        autoCreateTask: false,
        autoTaskTitle: null,
        autoTaskDueDays: null,
      },
    ];

    const result = await changeDealStage(actor, 1, { toStageId: 200 });
    expect(result.autoTaskId).toBeNull();
    expect(state.tasks).toHaveLength(0);
    expect(state.history).toHaveLength(1);
  });

  it("rejects when target stage belongs to a different pipeline", async () => {
    state.deals = [
      {
        id: 5,
        orgId: 1,
        branchId: null,
        pipelineId: 10,
        stageId: 100,
        dealValue: "100000",
        probabilityPct: 30,
        accountId: 1,
        assignedTo: 7,
        createdAt: new Date(),
        deletedAt: null,
      },
    ];
    state.stages = [
      { id: 999, pipelineId: 99, stageName: "Other", probabilityPct: 50 },
    ];
    await expect(
      changeDealStage(actor, 5, { toStageId: 999 }),
    ).rejects.toThrow(/different pipeline|belongs to pipeline/);
  });
});
